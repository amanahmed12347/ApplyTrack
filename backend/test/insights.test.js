import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { after, before, test } from 'node:test'
import mongoose from 'mongoose'
import { createApp } from '../src/app.js'
import { Application, ApplicationActivity, DeletionTask, IdempotencyReceipt, initApplications } from '../src/applications/models.js'
import { User, Session } from '../src/auth/models.js'
import { Interview, Reminder, Notification, initScheduling } from '../src/scheduling/models.js'
import { Note } from '../src/notes/model.js'
import { Resume } from '../src/resumes/model.js'

const origin = 'http://localhost:5173'
const owners = []
let base
let server
let alice
let bob

function client() {
  const cookies = new Map()
  let token
  async function send(path, method = 'GET', data, extra = {}) {
    const response = await fetch(base + path, {
      method, body: data === undefined ? undefined : JSON.stringify(data),
      headers: { Origin: origin, Cookie: [...cookies].map(pair => pair.join('=')).join('; '),
        ...(data !== undefined && { 'Content-Type': 'application/json' }), ...extra },
    })
    for (const cookie of response.headers.getSetCookie()) {
      const [name, value] = cookie.split(';')[0].split('=')
      if (value) cookies.set(name, value)
      else cookies.delete(name)
    }
    return { status: response.status, ...(response.status === 204 ? {} : await response.json()) }
  }
  return {
    send, async write(path, method, data, version, key = randomUUID()) {
      token ??= send('/auth/csrf').then(response => response.data.token)
      const result = await send(path, method, data, { 'X-CSRF-Token': await token, 'Idempotency-Key': key,
        ...(version && { 'If-Match': String(version) }) })
      if (path.startsWith('/auth/')) token = null
      return result
    },
  }
}

async function account() {
  const browser = client()
  const email = 'insights-' + randomUUID() + '@example.test'
  const password = 'Deterministic analytics test password'
  const registered = await browser.write('/auth/register', 'POST', { displayName: 'Insights Fixture', email, password })
  assert.equal(registered.status, 201)
  owners.push(registered.data.id)
  assert.equal((await browser.write('/auth/login', 'POST', { email, password })).status, 200)
  return browser
}

const path = job => '/applications/' + job.id
async function job(data, browser = alice) {
  const response = await browser.write('/applications', 'POST', { company: 'Fixture Company', title: 'Job ' + randomUUID(), ...data })
  assert.equal(response.status, 201, JSON.stringify(response))
  return response.data
}

async function patch(job, values, suffix = '', browser = alice) {
  return browser.write(path(job) + suffix, 'PATCH', values, job.version)
}

before(async () => {
  const uri = new URL(process.env.TEST_MONGO_URI)
  assert.equal(uri.pathname, '/applytrack_test')
  assert.notEqual(uri.pathname, new URL(process.env.MONGO_URI).pathname)
  await mongoose.connect(uri.href, { serverSelectionTimeoutMS: 5000 })
  await Promise.all([User.init(), Session.init(), initApplications(), initScheduling(), Note.init(), Resume.init()])
  server = createApp({ origin, secret: randomUUID(), production: false }, { bcryptCost: 4 }).listen(0, '127.0.0.1')
  await once(server, 'listening')
  base = 'http://127.0.0.1:' + server.address().port + '/api/v1'
  alice = await account()
  bob = await account()
})

after(async () => {
  if (server) await new Promise(resolve => server.close(resolve))
  if (mongoose.connection.readyState === 1) {
    const ownerId = { $in: owners }
    await Promise.all([Application, ApplicationActivity, DeletionTask, IdempotencyReceipt, Interview, Reminder, Notification, Note, Session]
      .map(Model => Model.deleteMany({ ownerId })))
    await User.deleteMany({ _id: ownerId })
  }
  await mongoose.disconnect()
})

test('empty analytics, all status buckets, historical facts, zero months and cohort isolation', async () => {
  assert.equal((await client().send('/dashboard/summary')).status, 401)
  const empty = (await alice.send('/dashboard/summary')).data
  assert.equal(empty.total, 0)
  assert.deepEqual(empty.responseRate, { numerator: 0, denominator: 0, percent: null })
  assert.deepEqual(empty.interviewConversionRate, { numerator: 0, denominator: 0, percent: null })
  assert.equal((await alice.send('/dashboard/monthly')).data.series.length, 6)
  assert.equal((await alice.send('/dashboard/monthly?months=25')).status, 422)
  assert.equal((await alice.send('/dashboard/monthly?appliedFrom=2019-01-01')).status, 422)

  for (let index = 0; index < 3; index++) await job({})
  const applied = await job({ status: 'applied', appliedOn: '2025-01-01' })
  const undated = await job({ status: 'applied' })
  const assessment = await job({ status: 'assessment', appliedOn: '2025-03-04' })
  const interview = await job({ status: 'interview', appliedOn: '2025-03-05' })
  await job({ status: 'offer', appliedOn: '2025-03-06' })
  const initiallyInterview = await job({ status: 'interview', appliedOn: '2025-01-07' })
  const rejected = (await patch(initiallyInterview, { status: 'rejected' }, '/status')).data
  await job({ status: 'withdrawn', appliedOn: '2025-03-07' })
  for (const record of [applied, undated, assessment, interview]) {
    const changed = await patch(record, {
      responseRecorded: true, ...(record.appliedOn && { firstResponseOn: record.appliedOn }),
    })
    assert.equal(changed.status, 200)
  }
  assert.equal((await patch(rejected, { firstResponseOn: '2024-12-31' })).status, 422)
  for (let round = 1; round <= 3; round++) {
    const response = await alice.write(path(interview) + '/interviews', 'POST', {
      kind: 'interview', label: 'Round ' + round, round, timeZone: 'UTC',
      startsAt: new Date(Date.now() + round * 7200000).toISOString(), reminderOffsets: [],
    })
    assert.equal(response.status, 201, JSON.stringify(response))
  }
  const archived = await job({ status: 'interview', appliedOn: '2025-01-08' })
  assert.equal((await patch(archived, { archived: true }, '/archive')).status, 200)
  const deleted = await job({ status: 'applied', appliedOn: '2025-02-08' })
  assert.equal((await alice.write(path(deleted), 'DELETE', undefined, deleted.version)).status, 202)
  await job({ status: 'interview', appliedOn: '2025-02-08' }, bob)
  const metrics = (await alice.send('/dashboard/summary')).data
  assert.equal(metrics.total, 10)
  assert.deepEqual(metrics.statuses, { saved: 3, applied: 2, assessment: 1, interview: 1, offer: 1, rejected: 1, withdrawn: 1 })
  assert.equal(metrics.submitted, 7)
  assert.equal(metrics.unknownDateCount, 1)
  assert.deepEqual([metrics.responseRate.numerator, metrics.responseRate.denominator], [4, 7])
  assert.deepEqual([metrics.interviewConversionRate.numerator, metrics.interviewConversionRate.denominator], [2, 7])
  assert.equal((await bob.send('/dashboard/summary')).data.total, 1)
  assert.equal((await alice.send('/dashboard/summary?includeArchived=true')).data.total, 11)
  const cohort = (await alice.send('/dashboard/summary?appliedFrom=2025-01-01&appliedTo=2025-02-28')).data
  assert.equal(cohort.total, 2)
  assert.equal(cohort.submitted, 2)
  assert.equal(cohort.unknownDateCount, 1)
  assert.equal(cohort.responseRate.percent, 50)
  assert.equal(cohort.interviewConversionRate.percent, 50)
  const monthly = (await alice.send('/dashboard/monthly?appliedFrom=2025-01-01&appliedTo=2025-03-31')).data
  assert.deepEqual(monthly.series, [{ month: '2025-01', count: 2 }, { month: '2025-02', count: 0 }, { month: '2025-03', count: 4 }])
  assert.equal(monthly.unknownDateCount, 1)
  const corrected = await patch(rejected, { interviewReachedOverride: false })
  assert.equal(corrected.status, 200)
  assert.equal((await alice.send('/dashboard/summary')).data.interviewConversionRate.numerator, 1)
  assert.equal((await patch(corrected.data, { interviewReachedOverride: null })).status, 200)
  assert.equal((await alice.send('/dashboard/summary')).data.interviewConversionRate.numerator, 2)
  assert.equal((await alice.send('/dashboard/commitments')).data.interviews, 3)
  const board = (await alice.send('/applications?status=interview&includeNextActivity=true&limit=8')).data
  assert.equal(board.length, 1)
  assert.equal(board[0].nextActivity.label, 'Round 1')
  const recent = (await alice.send('/dashboard/recent')).data
  assert.ok(recent.activities.length <= 6 && recent.applications.length <= 5)
  assert.ok(recent.activities.every(({ application }) => application.id !== archived.id && application.id !== deleted.id))
  assert.equal((await patch(interview, { status: 'offer' }, '/status')).status, 409)
})

test('calendar counts events, note-based follow-ups and reminders in the owner zone', async () => {
  const prefs = (await alice.send('/users/me/settings/notifications')).data
  assert.equal((await alice.write('/users/me/settings/notifications', 'PATCH',
    { timeZone: 'Asia/Kolkata', inApp: true, eventOffsetsMinutes: [60] }, prefs.version)).status, 200)
  const parent = await job({})
  const event = await alice.write(path(parent) + '/interviews', 'POST', {
    kind: 'assessment', label: 'Midnight-local assessment', timeZone: 'Asia/Kolkata',
    startsAt: '2031-01-01T19:00:00.000Z', reminderOffsets: [60],
  })
  assert.equal(event.status, 201, JSON.stringify(event))
  const note = await alice.write(path(parent) + '/notes', 'POST', {
    kind: 'follow_up', label: 'Calendar follow-up', timeZone: 'Asia/Kolkata', dueAt: '2031-01-01T19:15:00.000Z',
  })
  assert.equal(note.status, 201)
  const result = await alice.send('/activities/calendar?from=2031-01-01&to=2031-01-02&limit=1')
  assert.equal(result.status, 200, JSON.stringify(result))
  assert.equal(result.meta.total, 3)
  assert.deepEqual(result.meta.days.sort((a, b) => a.type.localeCompare(b.type)), [
    { date: '2031-01-02', type: 'assessment', count: 1 },
    { date: '2031-01-02', type: 'follow_up', count: 1 },
    { date: '2031-01-01', type: 'reminder', count: 1 },
  ])
  assert.equal((await alice.send('/activities/calendar?from=2031-01-02&to=2031-01-02')).data.length, 2)
  assert.equal((await bob.send('/activities/calendar?from=2031-01-01&to=2031-01-02')).meta.total, 0)
  assert.equal((await alice.send('/activities/calendar?from=2031-01-01&to=2031-04-05')).status, 422)
  assert.equal((await alice.send('/activities/calendar?from=2031-01-01')).status, 422)
  assert.equal((await patch(parent, { archived: true }, '/archive')).status, 200)
  assert.equal((await alice.send('/activities/calendar?from=2031-01-01&to=2031-01-02')).meta.total, 0)
})

test('duplicate review scopes identity, warns about similarity and supports deliberate reposts', async () => {
  const input = { company: 'Example Tech', title: 'Platform Developer', location: 'Pune', postingUrl: 'https://example.test/jobs/42?jobId=1' }
  const original = await job(input)
  const candidate = { ...input, postingUrl: input.postingUrl + '&utm_source=mail' }
  const review = (data, browser = alice) => browser.write('/applications/duplicate-check', 'POST', data)
  assert.equal((await review(candidate, bob)).data.confirmed.length, 0)
  assert.equal((await review({ ...candidate, excludeApplicationId: original.id }, bob)).status, 404)
  const possibleDraft = { ...input, postingUrl: null }
  const possible = await review(possibleDraft)
  assert.equal(possible.data.possible[0].id, original.id)
  assert.ok(possible.data.possible[0].reasons.length >= 2)
  assert.equal((await review({ ...possibleDraft, location: 'Delhi' })).data.possible.length, 0)
  const distinct = await job({ ...input, postingUrl: 'https://example.test/jobs/42?jobId=2' })
  assert.equal((await patch(distinct, { postingUrl: candidate.postingUrl })).error.code, 'DUPLICATE_APPLICATION')
  const archived = (await patch(original, { archived: true }, '/archive')).data
  assert.ok((await review(candidate)).data.confirmed[0].archived)
  const restored = await patch(archived, { archived: false }, '/archive')
  assert.equal(restored.status, 200)
  const route = path(original) + '/posting-instances'
  const key = randomUUID()
  const repostData = { ...candidate, reason: 'Recruiter opened a new requisition on the same page.' }
  assert.equal((await bob.write(route, 'POST', repostData)).status, 404)
  assert.equal((await alice.write(route, 'POST', { ...repostData, postingUrl: 'https://any.example.test/job/3' })).error.code, 'REPOST_IDENTITY_REQUIRED')
  const attempts = await Promise.all([alice.write(route, 'POST', repostData, undefined, key), alice.write(route, 'POST', repostData, undefined, key)])
  assert.deepEqual(attempts.map(result => result.status).sort(), [200, 201])
  const fresh = attempts.find(result => result.status === 201).data
  assert.notEqual(fresh.id, original.id)
  assert.equal(fresh.postingInstanceId, undefined)
  assert.equal((await alice.write('/applications', 'POST', { ...candidate, postingInstanceId: 'fake' })).status, 422)
  assert.equal((await alice.write(path(original), 'DELETE', undefined, restored.data.version)).status, 202)
  assert.equal((await alice.write('/applications', 'POST', candidate)).error.details.applicationId, fresh.id)
  assert.equal((await review({ ...candidate, excludeApplicationId: fresh.id })).data.confirmed.length, 0)
  const timeline = (await alice.send(path(fresh) + '/activities')).data
  assert.ok(timeline.some(entry => entry.type === 'posting_instance_created' && entry.reason === repostData.reason))
  const race = { ...input, postingUrl: 'https://example.test/jobs/43' }
  const duplicates = await Promise.all([alice.write('/applications', 'POST', race), alice.write('/applications', 'POST', race)])
  assert.deepEqual(duplicates.map(result => result.status).sort(), [201, 409])
})
