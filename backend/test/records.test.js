import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdir, rmdir, utimes } from 'node:fs/promises'
import { resolve } from 'node:path'
import { after, before, test } from 'node:test'
import mongoose from 'mongoose'
import { PDFDocument } from 'pdf-lib'
import { createApp } from '../src/app.js'
import { User, Session } from '../src/auth/models.js'
import { Application, ApplicationActivity, DeletionTask, IdempotencyReceipt, initApplications } from '../src/applications/models.js'
import { processDeletionTasks } from '../src/applications/deletions.js'
import { Interview, Notification, Reminder, initScheduling } from '../src/scheduling/models.js'
import { processReminderBatch } from '../src/scheduling/worker.js'
import { Resume } from '../src/resumes/model.js'
import { localStorage, hashFile, maxBytes } from '../src/resumes/storage.js'
import { clamScanner, processResumeBatch, removeOrphanFiles } from '../src/resumes/worker.js'
import { Note } from '../src/notes/model.js'

const origin = 'http://localhost:5173'
const root = resolve('.local/resumes/test-' + randomUUID())
const storage = localStorage(root)
const password = 'Synthetic records test password'
const owners = []
let server
let base
let bytes
let alice
let bob
const syntheticDate = hours => new Date(Date.now() + hours * 3600000)
const fileKey = () => randomBytes(24).toString('hex') + '.pdf'

function client() {
  const cookies = new Map()
  let csrf
  async function send(path, method = 'GET', data, extra = {}) {
    const multipart = data instanceof FormData
    const response = await fetch(base + path, {
      method, body: data === undefined ? undefined : multipart ? data : JSON.stringify(data),
      headers: {
        Origin: origin, Cookie: [...cookies].map(pair => pair.join('=')).join('; '),
        ...(data !== undefined && !multipart && { 'Content-Type': 'application/json' }), ...extra,
      },
    })
    for (const header of response.headers.getSetCookie()) {
      const [key, value] = header.split(';')[0].split('=')
      if (value) cookies.set(key, value)
      else cookies.delete(key)
    }
    const type = response.headers.get('Content-Type') ?? ''
    return { status: response.status, headers: response.headers, ...(type.startsWith('application/json')
      ? await response.json() : { bytes: Buffer.from(await response.arrayBuffer()) }) }
  }
  return {
    send, async write(path, method, data, version) {
      csrf ??= send('/auth/csrf').then(response => response.data.token)
      const result = await send(path, method, data, {
        'X-CSRF-Token': await csrf, 'Idempotency-Key': randomUUID(),
        ...(version && { 'If-Match': String(version) }),
      })
      if (path.startsWith('/auth/')) csrf = null
      return result
    },
  }
}

async function account() {
  const result = client()
  const email = 'records-' + randomUUID() + '@example.test'
  const registered = await result.write('/auth/register', 'POST', { email, password, displayName: 'Records Tester' })
  assert.equal(registered.status, 201)
  owners.push(registered.data.id)
  assert.equal((await result.write('/auth/login', 'POST', { email, password })).status, 200)
  return { ...result, id: registered.data.id }
}

function upload(browser, { content = bytes, name = 'Example Resume', version = 'V1', filename = 'example.pdf', type = 'application/pdf', extra } = {}) {
  const form = new FormData()
  form.set('name', name)
  form.set('versionLabel', version)
  form.set('file', new Blob([content], { type }), filename)
  if (extra) form.set('storageKey', '../outside.pdf')
  return browser.write('/resumes', 'POST', form)
}
const app = id => '/applications/' + id
const resume = id => '/resumes/' + id
const note = id => '/notes/' + id

async function job(browser = alice, details = {}) {
  const result = await browser.write('/applications', 'POST', { company: 'Private Fixture', title: 'Developer', ...details })
  assert.equal(result.status, 201, JSON.stringify(result))
  return result.data
}

before(async () => {
  const uri = new URL(process.env.TEST_MONGO_URI)
  assert.equal(uri.pathname, '/applytrack_test')
  assert.notEqual(uri.pathname, new URL(process.env.MONGO_URI).pathname)
  await mkdir(root, { recursive: true })
  await mongoose.connect(uri.href, { serverSelectionTimeoutMS: 5000 })
  await Promise.all([User.init(), Session.init(), initApplications(), initScheduling(), Note.init(), Resume.init()])
  const config = { production: false, origin, secret: randomBytes(32).toString('base64url') }
  server = createApp(config, { bcryptCost: 4, resumeStorage: storage }).listen(0, '127.0.0.1')
  await once(server, 'listening')
  base = 'http://127.0.0.1:' + server.address().port + '/api/v1'
  const pdf = await PDFDocument.create()
  pdf.addPage().drawText('Synthetic resume fixture')
  bytes = Buffer.from(await pdf.save())
  alice = await account()
  bob = await account()
})

after(async () => {
  if (server) await new Promise(resolve => server.close(resolve))
  if (mongoose.connection.readyState === 1) {
    const ownerId = { $in: owners }
    await Promise.all([Application, ApplicationActivity, Interview, Reminder, Notification, DeletionTask,
      IdempotencyReceipt, Session, Note, Resume].map(Model => Model.deleteMany({ ownerId })))
    await User.deleteMany({ _id: ownerId })
  }
  await mongoose.disconnect()
  for await (const file of storage.entries()) await storage.remove(file.key)
  await rmdir(root)
})

test('PDF validation, quarantine, real scanner when configured and owner-authorized download', async () => {
  assert.equal((await upload(alice, { content: Buffer.from('%PDF-1.7\nnot a PDF') })).status, 415)
  assert.equal((await upload(alice, { filename: 'example.exe.pdf', content: Buffer.from('invalid') })).status, 415)
  assert.equal((await upload(alice, { filename: 'example.exe' })).status, 415)
  assert.equal((await upload(alice, { type: 'text/plain' })).status, 415)
  assert.equal((await upload(alice, { content: Buffer.alloc(maxBytes + 1) })).status, 413)
  assert.ok((await upload(alice, { extra: true })).status >= 400)
  const received = await upload(alice, { filename: '../Owned.pdf' })
  assert.equal(received.status, 202, JSON.stringify(received))
  assert.equal(received.data.originalFilename, 'Owned.pdf')
  assert.equal(received.data.state, 'quarantined')
  assert.equal(received.data.storageKey, undefined)
  assert.equal(received.data.sha256, undefined)
  const url = resume(received.data.id) + '/file'
  assert.equal((await alice.send(url)).status, 409)
  assert.equal((await bob.send(url)).status, 404)
  assert.equal((await client().send(url)).status, 401)
  await processResumeBatch(storage, async () => 'unavailable', { ownerId: alice.id })
  const quarantined = await alice.send(resume(received.data.id))
  assert.equal(quarantined.data.state, 'quarantined')
  assert.equal(quarantined.data.scanStatus, 'SCAN_UNAVAILABLE')
  assert.equal((await alice.send(url)).status, 409)
  const configured = process.env.RESUME_CLAMSCAN_EXE && process.env.RESUME_CLAMAV_DB
  const scanner = configured ? clamScanner() : async () => 'clean'
  await processResumeBatch(storage, scanner, { now: syntheticDate(1), ownerId: alice.id })
  const downloaded = await alice.send(url)
  assert.equal(downloaded.status, 200, JSON.stringify(downloaded))
  assert.deepEqual(downloaded.bytes, bytes)
  assert.match(downloaded.headers.get('Content-Disposition'), /attachment.*Owned\.pdf/)
  assert.match(downloaded.headers.get('Cache-Control'), /no-store/)
  assert.equal(downloaded.headers.get('X-Content-Type-Options'), 'nosniff')
})

test('resume versions, linked conflicts, immutable snapshot and concurrent association/deletion', async () => {
  const first = (await upload(alice, { name: 'First resume' })).data
  const second = (await upload(alice, { name: 'Second resume', version: 'V2' })).data
  await processResumeBatch(storage, async () => 'clean', { ownerId: alice.id })
  let data = (await alice.send(resume(first.id))).data
  assert.equal((await bob.write('/applications', 'POST', { company: 'Foreign', title: 'Test', resumeId: data.id })).status, 404)
  let application = await job(alice, { resumeId: data.id })
  assert.equal(application.submittedResume.versionLabel, 'V1')
  assert.equal(application.submittedResume.sha256, undefined)
  const changed = await alice.write(resume(first.id), 'PATCH', { name: 'Renamed resume', archived: true }, data.version)
  assert.equal(changed.status, 200)
  assert.deepEqual((await alice.send(resume(first.id) + '/file')).bytes, bytes)
  assert.equal((await alice.send(app(application.id))).data.submittedResume.name, 'First resume')
  assert.equal((await alice.send('/resumes?archived=true')).data.find(row => row.id === first.id).applicationCount, 1)
  const conflict = await alice.write(resume(first.id), 'DELETE', undefined, changed.data.version)
  assert.equal(conflict.error.code, 'RESUME_LINKED')
  assert.equal(conflict.error.details.applications[0].id, application.id)
  data = (await alice.write(resume(first.id), 'PATCH', { archived: false }, changed.data.version)).data
  assert.equal(data.archivedAt, null)
  application = (await alice.write(app(application.id), 'PATCH', { resumeId: null }, application.version)).data
  assert.equal(application.resumeId, null)
  const secondReady = (await alice.send(resume(second.id))).data
  const [associate, remove] = await Promise.all([
    alice.write(app(application.id), 'PATCH', { resumeId: second.id }, application.version),
    alice.write(resume(second.id), 'DELETE', undefined, secondReady.version),
  ])
  assert.ok((associate.status === 200 && remove.error?.code === 'RESUME_LINKED') ||
    (associate.status === 404 && remove.status === 202), JSON.stringify([associate, remove]))
  const stored = (await alice.send(app(application.id))).data
  if (stored.resumeId) assert.equal((await alice.send(resume(stored.resumeId) + '/file')).status, 200)
  assert.equal((await alice.write(app(application.id), 'DELETE', undefined, stored.version)).status, 202)
  await processDeletionTasks()
  if (stored.resumeId) assert.equal((await alice.send(resume(stored.resumeId) + '/file')).status, 200)
})

test('quota, missing storage and orphan cleanup', async () => {
  const quota = await account()
  await Resume.insertMany(Array.from({ length: 19 }, (_, index) => ({
    ownerId: quota.id, name: 'Quota fixture ' + index, versionLabel: 'V1', originalFilename: 'quota.pdf',
    storageKey: fileKey(), sizeBytes: bytes.length, sha256: hashFile(bytes), state: 'failed', nextAttemptAt: new Date(),
  })))
  const responses = await Promise.all([upload(quota), upload(quota)])
  assert.deepEqual(responses.map(result => result.status).sort(), [202, 409])
  const id = responses.find(result => result.status === 202).data.id
  await processResumeBatch(storage, async () => 'clean', { ownerId: quota.id })
  const ready = await Resume.findById(id).lean()
  await storage.remove(ready.storageKey)
  assert.equal((await quota.send(resume(id) + '/file')).status, 404)
  assert.equal((await quota.send(resume(id))).data.state, 'failed')
  const orphan = fileKey()
  await storage.write(orphan, bytes)
  const past = syntheticDate(-36)
  await utimes(await storage.path(orphan), past, past)
  await removeOrphanFiles(storage)
  await assert.rejects(storage.read(orphan), { code: 'ENOENT' })
  await assert.rejects(storage.path('../escape.pdf'))
  const deletion = (await quota.send(resume(id))).data
  assert.equal((await quota.write(resume(id), 'DELETE', undefined, deletion.version)).status, 202)
  await processResumeBatch(storage, async () => 'clean', { ownerId: quota.id })
  assert.equal(await Resume.exists({ _id: id }), null)

  const recovery = await Resume.create({
    ownerId: bob.id, name: 'Interrupted fixture', versionLabel: 'V1', originalFilename: 'interrupted.pdf',
    storageKey: fileKey(), sizeBytes: bytes.length, sha256: hashFile(bytes), state: 'uploading', nextAttemptAt: new Date(),
  })
  await processResumeBatch(storage, async () => 'clean', { ownerId: bob.id })
  assert.equal((await Resume.findById(recovery.id)).scanResultCode, 'UPLOAD_INCOMPLETE')
  const rejected = (await upload(bob, { name: 'Scanner result fixture' })).data
  await processResumeBatch(storage, async () => 'detected', { ownerId: bob.id })
  assert.equal((await bob.send(resume(rejected.id))).data.scanStatus, 'SCAN_REJECTED')
  assert.equal((await bob.send(resume(rejected.id) + '/file')).status, 409)
})

test('plain-text notes, contacts, version checks and privacy', async () => {
  const application = await job()
  const path = app(application.id) + '/notes'
  const content = '<script>private fictional note</script>'
  const created = await alice.write(path, 'POST', { kind: 'interview_questions', body: content })
  assert.equal(created.status, 201, JSON.stringify(created))
  assert.equal((await bob.send(note(created.data.id))).status, 404)
  assert.equal((await bob.send(path)).status, 404)
  assert.equal((await bob.write(path, 'POST', { body: 'Foreign note' })).status, 404)
  const updated = await alice.write(note(created.data.id), 'PATCH', { kind: 'email_reference', body: 'Updated private note' }, created.data.version)
  assert.equal(updated.data.kind, 'email_reference')
  assert.equal((await alice.write(note(created.data.id), 'PATCH', { body: 'Stale' }, created.data.version)).status, 409)
  assert.equal((await alice.write(path, 'POST', { body: 'x'.repeat(10001) })).status, 422)
  assert.equal((await alice.send(path + '?limit=1')).meta.total, 1)
  assert.equal((await alice.write(note(created.data.id), 'DELETE', undefined, updated.data.version)).status, 204)
  assert.equal((await alice.send(note(created.data.id))).status, 404)
  const contact = { name: 'Sample Recruiter', role: 'recruiter', email: 'fictional@example.test', phone: '+91 010 000 0000' }
  for (const contacts of [[{ ...contact, email: 'no email' }], Array(11).fill(contact)]) {
    assert.equal((await alice.write(app(application.id), 'PATCH', { contacts }, application.version)).status, 422)
  }
  assert.equal((await bob.write(app(application.id), 'PATCH', { contacts: [contact] }, application.version)).status, 404)
  const saved = await alice.write(app(application.id), 'PATCH', { contacts: [contact] }, application.version)
  assert.equal(saved.data.contacts[0].phone, contact.phone)
  assert.equal((await alice.send('/applications')).data.find(item => item.id === application.id).contacts, undefined)
  const history = await alice.send(app(application.id) + '/activities')
  const serialized = JSON.stringify(history.data)
  for (const secret of [content, 'Updated private note', contact.email, contact.phone]) assert.ok(!serialized.includes(secret))
  assert.ok(history.data.some(event => event.type === 'contacts_updated'))
})

test('follow-up reminders follow schedule versions, legacy reminders persist and cleanup removes child notes', async () => {
  const application = await job()
  const path = app(application.id) + '/notes'
  const legacy = await alice.write('/reminders', 'POST', {
    applicationId: application.id, label: 'Legacy follow-up', kind: 'follow_up', dueAt: syntheticDate(8).toISOString(), timeZone: 'UTC',
  })
  assert.equal(legacy.status, 201)
  const planned = await alice.write(path, 'POST', {
    kind: 'follow_up', label: 'Contact team', body: 'Fictional instructions', dueAt: syntheticDate(5).toISOString(),
    timeZone: 'Asia/Kolkata', reminderOffset: 30,
  })
  assert.equal(planned.status, 201, JSON.stringify(planned))
  const original = await Reminder.findOne({ sourceId: planned.data.id }).lean()
  const moved = await alice.write(note(planned.data.id), 'PATCH', { dueAt: syntheticDate(6).toISOString() }, planned.data.version)
  assert.equal(moved.status, 200, JSON.stringify(moved))
  assert.equal(moved.data.scheduleVersion, 2)
  assert.equal((await Reminder.findById(original._id).lean()).state, 'cancelled')
  const current = await Reminder.findOne({ sourceId: planned.data.id, scheduleVersion: 2 }).lean()
  assert.ok(current)
  const agenda = (await alice.send('/activities/upcoming')).data
  assert.ok(agenda.some(item => item.id === planned.data.id && item.followUpTask))
  assert.ok(agenda.some(item => item.id === legacy.data.id && !item.followUpTask))
  assert.ok(!agenda.some(item => item.id === String(current._id)))
  await processReminderBatch({ clock: () => current.dueAt, ownerId: alice.id })
  assert.equal(await Notification.countDocuments({ reminderId: original._id }), 0)
  assert.equal(await Notification.countDocuments({ reminderId: current._id }), 1)
  const inbox = (await alice.send('/notifications')).data
  assert.ok(inbox.some(item => item.followUpId === planned.data.id && !item.eventId))
  const done = await alice.write(note(planned.data.id) + '/complete', 'POST', { outcome: 'Contacted' }, moved.data.version)
  assert.equal(done.data.followUpState, 'completed')
  assert.ok(!(await alice.send('/activities/upcoming')).data.some(item => item.id === planned.data.id))
  const another = await alice.write(path, 'POST', {
    kind: 'follow_up', label: 'Cancel next', dueAt: syntheticDate(9).toISOString(), timeZone: 'UTC', reminderOffset: 0,
  })
  const cancelled = await alice.write(note(another.data.id) + '/cancel', 'POST', {}, another.data.version)
  assert.equal(cancelled.data.followUpState, 'cancelled')
  assert.equal((await Reminder.findOne({ sourceId: another.data.id }).lean()).state, 'cancelled')
  const activity = (await alice.send(app(application.id) + '/activities')).data.map(item => item.type)
  for (const type of ['follow_up_scheduled', 'follow_up_rescheduled', 'follow_up_completed', 'follow_up_cancelled']) assert.ok(activity.includes(type))
  const archived = (await alice.write(app(application.id) + '/archive', 'PATCH', { archived: true }, application.version)).data
  assert.equal(await Reminder.countDocuments({ applicationId: application.id, state: 'pending' }), 0)
  assert.equal((await alice.write(path, 'POST', { kind: 'follow_up', label: 'Archived test', dueAt: syntheticDate(5).toISOString(),
    timeZone: 'UTC', reminderOffset: 60 })).error.code, 'ARCHIVED_APPLICATION')
  const restored = (await alice.write(app(application.id) + '/archive', 'PATCH', { archived: false }, archived.version)).data
  assert.equal(await Reminder.countDocuments({ applicationId: application.id, state: 'pending' }), 0)
  assert.equal((await alice.write(app(application.id), 'DELETE', undefined, restored.version)).status, 202)
  assert.equal((await alice.send(note(planned.data.id))).status, 404)
  assert.equal((await alice.write(path, 'POST', { body: 'Deleted job' })).status, 404)
  await processDeletionTasks()
  assert.equal(await Note.countDocuments({ applicationId: application.id }), 0)
  assert.equal(await Notification.countDocuments({ applicationId: application.id }), 0)
})
