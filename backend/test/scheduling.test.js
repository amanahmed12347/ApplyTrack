import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { setTimeout as pause } from 'node:timers/promises'
import { after, before, test } from 'node:test'
import mongoose from 'mongoose'
import { createApp } from '../src/app.js'
import { Application, ApplicationActivity, DeletionTask, IdempotencyReceipt, initApplications } from '../src/applications/models.js'
import { processDeletionTasks } from '../src/applications/deletions.js'
import { Session, User } from '../src/auth/models.js'
import { Interview, Notification, Reminder, initScheduling } from '../src/scheduling/models.js'
import { processReminderBatch } from '../src/scheduling/worker.js'

const origin = 'http://localhost:5173'
const config = { production: false, origin, secret: randomUUID() }
const owners = []
let server
let base
let alice
let bob
let job
let clock = new Date()
const hours = (value, start = clock) => new Date(start.getTime() + value * 3600000)

function browser() {
  const cookies = new Map()
  let csrf
  async function send(path, method = 'GET', data, headers = {}) {
    const response = await fetch(base + path, {
      method, body: data === undefined ? undefined : JSON.stringify(data),
      headers: { Origin: origin, Cookie: [...cookies].map(pair => pair.join('=')).join('; '),
        ...(data !== undefined && { 'Content-Type': 'application/json' }), ...headers },
    })
    for (const cookie of response.headers.getSetCookie()) {
      const [name, value] = cookie.split(';')[0].split('=')
      if (value) cookies.set(name, value)
      else cookies.delete(name)
    }
    return { status: response.status, ...(response.status === 204 ? {} : await response.json()) }
  }
  return {
    send, async write(path, method, data, { version, key, headers } = {}) {
      csrf ??= send('/auth/csrf').then(result => result.data.token)
      const result = await send(path, method, data, { 'X-CSRF-Token': await csrf, ...headers,
        ...(version && { 'If-Match': String(version) }), ...(key && { 'Idempotency-Key': key }) })
      if (path.startsWith('/auth/')) csrf = null
      return result
    },
  }
}

async function account() {
  const client = browser()
  const email = 'sched-' + randomUUID() + '@example.test'
  const password = 'example scheduler password'
  const registration = await client.write('/auth/register', 'POST', { displayName: 'Scheduling Fixture', email, password })
  assert.equal(registration.status, 201)
  owners.push(registration.data.id)
  assert.equal((await client.write('/auth/login', 'POST', { email, password })).status, 200)
  return { ...client, owner: registration.data.id }
}

async function createJob(client = alice) {
  const result = await client.write('/applications', 'POST', { company: 'Schedule Fixture', title: 'Developer' }, { key: randomUUID() })
  assert.equal(result.status, 201)
  return result.data
}
const app = id => '/applications/' + id
const appts = id => app(id) + '/interviews'
const event = id => '/interviews/' + id
const schedule = (data, client = alice, parent = job, key = randomUUID()) => client.write(appts(parent.id), 'POST',
  { kind: 'interview', label: 'Technical interview', startsAt: hours(30).toISOString(), timeZone: 'Asia/Kolkata', ...data }, { key })
const reminder = (data, client = alice, key = randomUUID()) => client.write('/reminders', 'POST',
  { label: 'Review posting', dueAt: hours(2).toISOString(), timeZone: 'UTC', ...data }, { key })
const update = (path, method, data, item, client = alice) => client.write(path, method, data, { version: item.version })
const tick = when => processReminderBatch({ clock: () => when, jitter: () => 0.5, ownerId: alice.owner })

before(async () => {
  const uri = new URL(process.env.TEST_MONGO_URI)
  assert.equal(uri.pathname, '/applytrack_test')
  assert.notEqual(uri.pathname, new URL(process.env.MONGO_URI).pathname)
  await mongoose.connect(uri.href)
  await Promise.all([User.init(), Session.init(), initApplications(), initScheduling()])
  server = createApp(config, { bcryptCost: 4 }).listen(0, '127.0.0.1')
  await once(server, 'listening')
  base = 'http://127.0.0.1:' + server.address().port + '/api/v1'
  alice = await account()
  bob = await account()
  job = await createJob()
  clock = new Date()
})

after(async () => {
  if (server) await new Promise(resolve => server.close(resolve))
  if (mongoose.connection.readyState === 1) {
    const ownerId = { $in: owners }
    await Promise.all([Application, ApplicationActivity, Interview, Reminder, Notification, DeletionTask, IdempotencyReceipt, Session]
      .map(Model => Model.deleteMany({ ownerId })))
    await User.deleteMany({ _id: ownerId })
  }
  await mongoose.disconnect()
})

test('multiple rounds and an assessment have independent state, idempotency and history', async () => {
  const key = randomUUID()
  const input = { round: 1, channel: 'video', meetingUrl: 'https://example.test/meeting', notes: '<script>plain text</script>' }
  const replies = await Promise.all([schedule(input, alice, job, key), schedule(input, alice, job, key)])
  assert.deepEqual(replies.map(result => result.status).sort(), [200, 201], JSON.stringify(replies))
  assert.equal(replies[0].data.id, replies[1].data.id)
  const first = replies.find(result => result.status === 201).data
  assert.equal(first.reminders.length, 2)
  const round2 = await schedule({ round: 2, startsAt: hours(35).toISOString() })
  const assessment = await schedule({ kind: 'assessment', label: 'Aptitude test', startsAt: hours(40).toISOString(), reminderOffsets: [] })
  assert.equal(round2.status, 201, JSON.stringify(round2))
  assert.equal(assessment.status, 201, JSON.stringify(assessment))
  assert.equal((await alice.send(appts(job.id))).data.length, 3)
  const edited = await update(event(first.id), 'PATCH', { instructions: 'Use the invite link' }, first)
  assert.equal(edited.status, 200)
  assert.equal(edited.data.instructions, 'Use the invite link')
  const unchanged = await update(event(first.id), 'PATCH', { instructions: 'Use the invite link' }, edited.data)
  assert.equal(unchanged.data.version, edited.data.version)
  assert.equal((await update(event(first.id), 'PATCH', { label: 'Stale' }, first)).status, 409)
  const finished = await update(event(first.id) + '/complete', 'POST', { status: 'completed', outcome: 'Passed' }, edited.data)
  assert.equal(finished.data.status, 'completed')
  assert.equal(finished.data.outcome, 'Passed')
  const noShow = await update(event(round2.data.id) + '/complete', 'POST', { status: 'no_show' }, round2.data)
  assert.equal(noShow.data.status, 'no_show')
  const cancelled = await update(event(assessment.data.id) + '/cancel', 'POST', { reason: 'Withdrawn by recruiter' }, assessment.data)
  assert.equal(cancelled.data.status, 'cancelled')
  assert.equal((await alice.send(app(job.id))).data.status, 'saved')
  const types = (await alice.send(app(job.id) + '/activities')).data.map(item => item.type)
  for (const type of ['interview_scheduled', 'assessment_scheduled', 'interview_completed', 'event_no_show', 'event_cancelled']) {
    assert.ok(types.includes(type), types.join(','))
  }
  assert.equal(types.filter(type => type === 'event_updated').length, 1)
  assert.equal(await Reminder.countDocuments({ sourceId: first.id, state: 'cancelled' }), 2)
})

test('time zones, DST gaps and folds, past-date and overlap confirmations', async () => {
  const parent = await createJob()
  const local = { startsAt: undefined, startsLocal: '2030-03-10T02:30', timeZone: 'America/New_York', reminderOffsets: [] }
  const gap = await schedule(local, alice, parent)
  assert.equal(gap.error.code, 'INVALID_TIME', JSON.stringify(gap))
  const invalid = await schedule({ ...local, startsLocal: '2030-02-30T02:30' }, alice, parent)
  assert.equal(invalid.status, 422)
  const fold = { ...local, startsLocal: '2030-11-03T01:30' }
  const ambiguous = await schedule(fold, alice, parent)
  assert.equal(ambiguous.error.code, 'AMBIGUOUS_TIME')
  assert.equal(ambiguous.error.details.earlier, '-04:00')
  const later = await schedule({ ...fold, startsOccurrence: 'later' }, alice, parent)
  assert.equal(later.data.startsAt, '2030-11-03T06:30:00.000Z')
  const early = await schedule({ ...fold, startsOccurrence: 'earlier' }, alice, parent)
  assert.equal(early.data.startsAt, '2030-11-03T05:30:00.000Z')
  const overlap = await schedule({ ...fold, startsOccurrence: 'later' }, alice, parent)
  assert.equal(overlap.error.code, 'CONFIRM_OVERLAP')
  assert.equal((await schedule({ ...fold, startsOccurrence: 'later', confirmOverlap: true }, alice, parent)).status, 201)
  const invalidEnd = await schedule({ endsAt: hours(30).toISOString() }, alice, parent)
  assert.equal(invalidEnd.error.code, 'INVALID_END')
  assert.equal((await schedule({ meetingUrl: 'file:///private.txt' }, alice, parent)).status, 422)
  const past = { startsAt: hours(-3).toISOString(), reminderOffsets: [60] }
  assert.equal((await schedule(past, alice, parent)).error.code, 'CONFIRM_PAST')
  const saved = await schedule({ ...past, confirmPast: true }, alice, parent)
  assert.equal(saved.status, 201)
  assert.equal(saved.data.reminders.length, 0)
})

test('reschedule replaces reminders atomically and old deliveries are obsolete in a delivery race', async () => {
  const parent = await createJob()
  const first = (await schedule({ startsAt: hours(3).toISOString(), reminderOffsets: [60] }, alice, parent)).data
  const old = await Reminder.findOne({ sourceId: first.id }).lean()
  const due = old.dueAt
  const changedTime = hours(9).toISOString()
  const [changed] = await Promise.all([
    update(event(first.id) + '/reschedule', 'POST', { startsAt: changedTime, timeZone: 'Asia/Kolkata' }, first),
    tick(due),
  ])
  assert.equal(changed.status, 200, JSON.stringify(changed))
  assert.equal(changed.data.startsAt, changedTime)
  assert.equal(changed.data.scheduleVersion, 2)
  const latest = await Reminder.findOne({ sourceId: first.id, scheduleVersion: 2 }).lean()
  assert.equal(latest.state, 'pending')
  const status = (await Reminder.findById(old._id).lean()).state
  assert.ok(['sent', 'cancelled'].includes(status))
  const oldNotices = await Notification.find({ reminderId: old._id }).lean()
  assert.ok(oldNotices.length <= 1)
  assert.ok(oldNotices.every(item => item.obsoleteAt))
  await tick(due)
  assert.equal(await Notification.countDocuments({ reminderId: old._id }), oldNotices.length)
  const timeline = (await alice.send(app(parent.id) + '/activities')).data
  const entry = timeline.find(item => item.type === 'interview_rescheduled')
  assert.equal(entry.changes.schedule.before.startsAt, first.startsAt)
  assert.equal(entry.changes.schedule.after.startsAt, changedTime)
  const agenda = await alice.send('/activities/upcoming')
  assert.equal(agenda.data.find(item => item.id === first.id).at, changedTime)
  assert.equal((await bob.send(event(first.id))).status, 404)
  assert.equal((await bob.send('/reminders/' + latest._id)).status, 404)
})

test('a failed history write rolls back the schedule and replacement reminders', async ({ mock }) => {
  const parent = await createJob()
  const item = (await schedule({ startsAt: hours(11).toISOString(), reminderOffsets: [60] }, alice, parent)).data
  const oldReminder = await Reminder.findOne({ sourceId: item.id }).lean()
  const fail = mock.method(ApplicationActivity, 'insertMany', async () => { throw new Error('history write failed') })
  try {
    const changed = await update(event(item.id) + '/reschedule', 'POST',
      { startsAt: hours(12).toISOString(), timeZone: 'UTC' }, item)
    assert.equal(changed.status, 500)
  } finally {
    fail.mock.restore()
  }
  const saved = (await alice.send(event(item.id))).data
  assert.equal(saved.startsAt, item.startsAt)
  assert.equal(saved.scheduleVersion, item.scheduleVersion)
  assert.equal(await Reminder.countDocuments({ sourceId: item.id }), 1)
  assert.equal((await Reminder.findById(oldReminder._id).lean()).state, 'pending')
})

test('durable leases, concurrent workers, retry and expired reminders', async ({ mock }) => {
  const result = await reminder({ kind: 'follow_up', applicationId: job.id })
  assert.equal(result.status, 201)
  const at = new Date(result.data.dueAt)
  const row = await Reminder.findByIdAndUpdate(result.data.id, {
    $set: { state: 'processing', leaseOwner: 'stopped-worker', leaseUntil: new Date(at.getTime() + 100) },
  })
  await tick(at)
  assert.equal(await Notification.countDocuments({ reminderId: row.id }), 0)
  const failure = mock.method(Notification, 'create', async () => { throw new Error('simulated outage') })
  const recovered = new Date(at.getTime() + 200)
  try {
    await tick(recovered)
  } finally {
    failure.mock.restore()
  }
  const retry = await Reminder.findById(row.id).lean()
  assert.equal(retry.state, 'pending')
  assert.equal(retry.attempts, 1)
  assert.equal(retry.nextAttemptAt.getTime(), recovered.getTime() + 30000)
  await tick(recovered)
  assert.equal(await Notification.countDocuments({ reminderId: row.id }), 0)
  await Promise.all([tick(retry.nextAttemptAt), tick(retry.nextAttemptAt)])
  assert.equal(await Notification.countDocuments({ reminderId: row.id }), 1)
  assert.equal((await Reminder.findById(row.id).lean()).state, 'sent')

  const bad = (await reminder({ label: 'Retry limit', dueAt: hours(14).toISOString() })).data
  const retryFailure = mock.method(Notification, 'create', async () => { throw new Error('repeated failure') })
  let next = new Date(bad.dueAt)
  try {
    for (let i = 0; i < 5; i++) {
      await tick(next)
      next = (await Reminder.findById(bad.id).lean()).nextAttemptAt
    }
  } finally {
    retryFailure.mock.restore()
  }
  assert.equal((await Reminder.findById(bad.id).lean()).state, 'failed')

  const expiring = (await reminder({ label: 'Too late', dueAt: hours(15).toISOString() })).data
  const passed = (await schedule({ startsAt: hours(16).toISOString(), reminderOffsets: [30] })).data
  await tick(hours(169, new Date(expiring.dueAt)))
  assert.equal((await Reminder.findById(expiring.id).lean()).state, 'expired')
  assert.equal(await Notification.countDocuments({ reminderId: expiring.id }), 0)
  assert.equal((await Reminder.findOne({ sourceId: passed.id }).lean()).state, 'expired')
})

test('read, unread, mark all with a watermark, deletion and cross-account isolation', async () => {
  const key = randomUUID()
  const draft = { dueAt: hours(1).toISOString(), label: 'First inbox fixture' }
  const replies = await Promise.all([reminder(draft, alice, key), reminder(draft, alice, key)])
  assert.deepEqual(replies.map(result => result.status).sort(), [200, 201], JSON.stringify(replies))
  const [first] = replies
  await tick(new Date(first.data.dueAt))
  const inbox = await alice.send('/notifications?unread=true')
  const row = inbox.data.find(item => item.title === draft.label)
  assert.ok(row)
  assert.ok(inbox.meta.unreadCount >= 1)
  assert.equal((await bob.send('/notifications')).meta.unreadCount, 0)
  assert.equal((await update('/notifications/' + row.id + '/read', 'PATCH', { read: true }, row, bob)).status, 404)
  assert.equal((await update('/reminders/' + first.data.id, 'PATCH', { label: 'Foreign' }, first.data, bob)).status, 404)
  assert.equal((await schedule({}, bob)).status, 404)
  assert.equal((await bob.send(appts(job.id))).status, 404)
  const read = await update('/notifications/' + row.id + '/read', 'PATCH', { read: true }, row)
  assert.ok(read.data.readAt)
  assert.equal((await update('/notifications/' + row.id + '/read', 'PATCH', { read: false }, read.data)).data.readAt, null)
  const second = (await reminder({ label: 'New after inbox watermark', dueAt: hours(1.1).toISOString() })).data
  await tick(new Date(second.dueAt))
  await alice.write('/notifications/read-all', 'POST', { throughSequence: inbox.meta.throughSequence })
  const unread = await alice.send('/notifications?unread=true')
  assert.ok(unread.data.some(item => item.title === second.label))
  assert.ok(!unread.data.some(item => item.title === draft.label))
  const deleteRow = unread.data.find(item => item.title === second.label)
  assert.equal((await update('/notifications/' + deleteRow.id, 'DELETE', undefined, deleteRow)).status, 204)
  await tick(new Date(second.dueAt))
  assert.equal(await Notification.countDocuments({ reminderId: second.id }), 0)
})

test('terminal choices, archive/restore, preferences and deletion guard child lifecycles', async () => {
  const parent = await createJob()
  const appointment = (await schedule({ startsAt: hours(70).toISOString() }, alice, parent)).data
  const active = (await reminder({ applicationId: parent.id, dueAt: hours(100).toISOString() })).data
  const kept = await update(app(parent.id) + '/status', 'PATCH', { status: 'offer', terminalReminderChoice: 'keep' }, parent)
  assert.equal((await Reminder.findById(active.id).lean()).state, 'pending')
  assert.equal((await schedule({}, alice, parent)).error.code, 'CONFIRM_TERMINAL_SCHEDULE')
  const rejected = await update(app(parent.id) + '/status', 'PATCH', { status: 'rejected' }, kept.data)
  assert.equal((await Reminder.findById(active.id).lean()).state, 'cancelled')
  assert.equal((await alice.send(event(appointment.id))).data.status, 'scheduled')
  const explicit = await reminder({ applicationId: parent.id, confirmTerminalSchedule: true, dueAt: hours(100).toISOString() })
  assert.equal(explicit.status, 201)
  const archived = await update(app(parent.id) + '/archive', 'PATCH', { archived: true }, rejected.data)
  assert.equal((await Reminder.findById(explicit.data.id).lean()).state, 'cancelled')
  assert.equal((await schedule({ confirmTerminalSchedule: true }, alice, parent)).error.code, 'ARCHIVED_APPLICATION')
  assert.ok(!(await alice.send('/activities/upcoming')).data.some(item => item.id === appointment.id))
  const restored = await update(app(parent.id) + '/archive', 'PATCH', { archived: false }, archived.data)
  assert.equal((await Reminder.findById(explicit.data.id).lean()).state, 'cancelled')
  const oldPrefs = (await alice.send('/users/me/settings/notifications')).data
  const pending = (await reminder({ dueAt: hours(150).toISOString() })).data
  const prefs = await update('/users/me/settings/notifications', 'PATCH', {
    inApp: false, eventOffsetsMinutes: [120], timeZone: 'Asia/Kolkata',
  }, oldPrefs)
  assert.equal(prefs.status, 200)
  assert.equal((await reminder({})).error.code, 'NOTIFICATIONS_DISABLED')
  assert.equal((await Reminder.findById(pending.id).lean()).state, 'cancelled')
  assert.equal((await update('/users/me/settings/notifications', 'PATCH', { inApp: true,
    eventOffsetsMinutes: [120], timeZone: 'Asia/Kolkata' }, prefs.data)).status, 200)

  const concurrent = await Promise.all([
    update(app(parent.id), 'DELETE', undefined, restored.data),
    schedule({ confirmTerminalSchedule: true, confirmOverlap: true }, alice, parent),
  ])
  assert.equal(concurrent[0].status, 202)
  assert.ok([201, 404].includes(concurrent[1].status))
  assert.equal((await alice.send(event(appointment.id))).status, 404)
  assert.equal((await reminder({ applicationId: parent.id, confirmTerminalSchedule: true })).status, 404)
  await processDeletionTasks()
  for (const Model of [Interview, Reminder, Notification, ApplicationActivity]) {
    assert.equal(await Model.countDocuments({ applicationId: parent.id }), 0)
  }
  assert.equal((await alice.send(app(job.id))).status, 200)
})

test('the standalone worker process delivers a persisted send-now reminder', async () => {
  const saved = await reminder({ label: 'Standalone live worker', dueAt: hours(-1).toISOString(), overdueReminderChoice: 'send_now' })
  assert.equal(saved.status, 201, JSON.stringify(saved))
  const worker = spawn(process.execPath, ['--env-file=.env', 'backend/src/reminder-worker.js'], {
    windowsHide: true, env: { ...process.env, MONGO_URI: process.env.TEST_MONGO_URI }, stdio: ['ignore', 'pipe', 'pipe'],
  })
  let log = ''
  worker.stdout.on('data', chunk => { log += chunk.toString() })
  worker.stderr.on('data', chunk => { log += chunk.toString() })
  try {
    for (let i = 0; i < 80; i++) {
      if (await Notification.exists({ reminderId: saved.data.id })) break
      if (worker.exitCode !== null) break
      await pause(250)
    }
    assert.match(log, /worker running/)
    assert.equal(await Notification.countDocuments({ reminderId: saved.data.id }), 1, log)
    assert.equal((await Reminder.findById(saved.data.id).lean()).state, 'sent')
  } finally {
    if (worker.exitCode === null) {
      worker.kill()
      await once(worker, 'exit')
    }
  }
})
