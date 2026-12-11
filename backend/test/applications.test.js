import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { after, before, test } from 'node:test'
import mongoose from 'mongoose'
import { createApp } from '../src/app.js'
import { Session, User } from '../src/auth/models.js'
import { Application, ApplicationActivity, DeletionTask, IdempotencyReceipt, initApplications } from '../src/applications/models.js'
import { processDeletionTasks } from '../src/applications/deletions.js'
import { statuses } from '../../shared/applications.js'

const origin = 'http://localhost:5173'
const config = { production: false, origin, secret: randomBytes(48).toString('base64url') }
const accounts = []
const password = 'application test password'
let server
let base
let alice
let bob

async function start() {
  const uri = new URL(process.env.TEST_MONGO_URI)
  assert.equal(uri.pathname, '/applytrack_test')
  assert.notEqual(uri.pathname, new URL(process.env.MONGO_URI).pathname)
  await mongoose.connect(uri.href, { serverSelectionTimeoutMS: 5000 })
  await Promise.all([User.init(), Session.init(), initApplications()])
  server = createApp(config, { bcryptCost: 4 }).listen(0, '127.0.0.1')
  await new Promise((resolve, reject) => server.once('listening', resolve).once('error', reject))
  base = 'http://127.0.0.1:' + server.address().port + '/api/v1'
}

async function stop() {
  if (server) await new Promise(resolve => server.close(resolve))
  server = undefined
  await mongoose.disconnect()
}

function client() {
  const cookies = new Map()
  async function send(path, method = 'GET', data, headers = {}) {
    const response = await fetch(base + path, {
      method,
      headers: { Origin: origin, Cookie: [...cookies].map(([name, value]) => name + '=' + value).join('; '),
        ...(data === undefined ? {} : { 'Content-Type': 'application/json' }), ...headers },
      body: data === undefined ? undefined : JSON.stringify(data),
    })
    for (const cookie of response.headers.getSetCookie()) {
      const [name, value] = cookie.split(';')[0].split('=')
      if (value) cookies.set(name, value)
      else cookies.delete(name)
    }
    return { status: response.status, ...(response.status === 204 ? {} : await response.json()) }
  }
  let tokenRequest
  async function write(path, method, data, headers = {}) {
    tokenRequest ??= send('/auth/csrf')
    const token = (await tokenRequest).data.token
    const response = await send(path, method, data, { 'X-CSRF-Token': token, ...headers })
    if (path.startsWith('/auth/')) tokenRequest = null
    return response
  }
  return { send, write }
}

async function account() {
  const browser = client()
  const email = 'app-' + randomUUID() + '@example.test'
  const registration = await browser.write('/auth/register', 'POST', { displayName: 'Application Tester', email, password })
  assert.equal(registration.status, 201)
  accounts.push(registration.data.id)
  assert.equal((await browser.write('/auth/login', 'POST', { email, password })).status, 200)
  return browser
}

function create(browser, data, key = randomUUID()) {
  return browser.write('/applications', 'POST', data, { 'Idempotency-Key': key })
}
const item = id => '/applications/' + id

function change(browser, job, suffix, data, method = 'PATCH') {
  return browser.write(item(job.id) + suffix, method, data, { 'If-Match': String(job.version) })
}

before(async () => {
  await start()
  alice = await account()
  bob = await account()
})

after(async () => {
  if (mongoose.connection.readyState === 1) {
    const ownerId = { $in: accounts }
    await Promise.all([Application.deleteMany({ ownerId }), ApplicationActivity.deleteMany({ ownerId }),
      IdempotencyReceipt.deleteMany({ ownerId }), DeletionTask.deleteMany({ ownerId }), Session.deleteMany({ ownerId })])
    await User.deleteMany({ _id: ownerId })
  }
  await stop()
})

test('required-only and full applications survive server restart', async () => {
  const result = await create(alice, { company: ' Example ', title: 'Engineer' })
  assert.equal(result.status, 201, JSON.stringify(result))
  const job = result.data
  assert.equal(job.company, 'Example')
  assert.equal(job.status, 'saved')
  for (const key of ['appliedOn', 'submittedAt', 'postingUrl', 'salary', 'location', 'description']) assert.equal(job[key], null)
  assert.equal(job.ownerId, undefined)
  assert.equal(job.identityKeys, undefined)
  const full = await create(alice, {
    company: 'Complete', title: 'Lead', location: 'Pune', status: 'applied',
    employmentType: 'full_time', workMode: 'hybrid', salary: { min: 10, max: 20, currency: 'inr', period: 'monthly' },
    source: 'Company site', postingUrl: 'https://example.test/jobs/lead?id=42', description: '<b>Plain text</b>', appliedOn: '2024-02-29',
  })
  assert.equal(full.status, 201, JSON.stringify(full))
  assert.equal(full.data.salary.currency, 'INR')
  assert.ok(full.data.submittedAt)
  await stop()
  await start()
  assert.deepEqual((await alice.send(item(full.data.id))).data, full.data)
  const activities = (await alice.send(item(full.data.id) + '/activities')).data
  assert.deepEqual(new Set(activities.map(event => event.type)), new Set(['created', 'submitted']))
  assert.equal(activities.find(event => event.type === 'submitted').effectiveOn, '2024-02-29')
})

test('validation rejects fake dates, invalid currency, unsafe URLs, operators and client-owned fields', async () => {
  const input = { company: 'Valid', title: 'Job' }
  for (const values of [
    { appliedOn: '2025-02-29' }, { appliedOn: '2099-01-01' }, { postingUrl: 'javascript:alert(1)' },
    { postingUrl: 'https://person:password@example.test/jobs/123' }, { company: { $ne: '' } },
    { ownerId: accounts[1] }, { salary: { min: 2, max: 1, currency: 'INR', period: 'yearly' } },
    { salary: { min: 2, currency: 'ZZZ', period: 'yearly' } },
  ]) assert.equal((await create(alice, { ...input, ...values })).status, 422, JSON.stringify(values))
  assert.equal((await client().send('/applications')).status, 401)
  assert.equal((await alice.send('/applications', 'POST', input)).status, 403)
  for (const path of ['?limit=101', '?status[$ne]=saved', '?appliedFrom=2026-02-30', '?appliedFrom=2025-02-03&appliedTo=2025-02-01']) {
    assert.equal((await alice.send('/applications' + path)).status, 422)
  }
})

test('all 49 status pairs allow transitions and suppress no-op events', async () => {
  const { data: first } = await create(alice, { company: 'Transitions', title: 'Candidate' })
  let job = first
  let expected = 0
  const names = Object.keys(statuses)
  for (const from of names) {
    for (const to of names) {
      if (job.status !== from) {
        const reset = await change(alice, job, '/status', { status: from })
        assert.equal(reset.status, 200, JSON.stringify(reset))
        job = reset.data
        expected++
      }
      const result = await change(alice, job, '/status', { status: to, reason: 'Test change', effectiveOn: '2024-02-29' })
      assert.equal(result.status, 200, JSON.stringify(result))
      assert.equal(result.data.status, to)
      assert.equal(result.data.version, job.version + Number(to !== from))
      if (to !== from) expected++
      job = result.data
    }
  }
  assert.equal(job.appliedOn, null)
  assert.ok(job.submittedAt)
  const output = await alice.send(item(job.id) + '/activities?limit=100')
  assert.equal(output.data.filter(event => event.type === 'status_changed').length, expected)
  assert.equal(output.data.filter(event => event.type === 'submitted').length, 1)
  assert.equal(output.data.find(event => event.reason === 'Test change').effectiveOn, '2024-02-29')
  assert.equal((await change(alice, job, '', { status: 'saved' })).status, 422)
})

test('updates, submissions, optimistic concurrency and activity rollback', async ({ mock }) => {
  const { data: job } = await create(alice, { company: 'Concurrency', title: 'Engineer' })
  const [one, two] = await Promise.all([
    change(alice, job, '', { title: 'Senior Engineer' }),
    change(alice, job, '', { title: 'Staff Engineer' }),
  ])
  assert.deepEqual([one.status, two.status].sort(), [200, 409])
  const latest = (await alice.send(item(job.id))).data
  assert.equal(latest.version, 2)
  assert.equal((await alice.write(item(job.id), 'PATCH', { title: 'Other' })).status, 428)
  const same = await change(alice, latest, '', { title: latest.title })
  assert.equal(same.data.version, latest.version)
  const stub = mock.method(ApplicationActivity, 'insertMany', async () => { throw new Error('test rollback') })
  try {
    assert.equal((await change(alice, latest, '', { title: 'Rollback this' })).status, 500)
    assert.equal((await create(alice, { company: 'Rollback only', title: 'Should not exist' })).status, 500)
  } finally {
    stub.mock.restore()
  }
  assert.equal((await alice.send(item(job.id))).data.title, latest.title)
  assert.equal((await alice.send('/applications?search=Rollback%20only')).meta.total, 0)
  const submitted = await change(alice, latest, '', { appliedOn: '2025-04-02' })
  assert.ok(submitted.data.submittedAt)
  const corrected = await change(alice, submitted.data, '', { appliedOn: '2025-04-03' })
  const clear = await change(alice, corrected.data, '', { appliedOn: null, submitted: false })
  assert.equal(clear.data.appliedOn, null)
  assert.equal(clear.data.submittedAt, null)
  const acts = (await alice.send(item(job.id) + '/activities')).data
  assert.equal(acts.filter(event => event.type === 'details_updated').length, 1)
  assert.equal(acts.filter(event => event.type === 'submission_corrected').length, 2)
  assert.equal(acts.find(event => event.changes.appliedOn?.after === '2025-04-03').changes.appliedOn.before, '2025-04-02')
})

test('idempotency and concurrent duplicate protection are owner scoped', async () => {
  const key = randomUUID()
  const input = { company: 'Posting', title: 'Engineer', postingUrl: 'https://careers.example.test/jobs/apply?jobId=10&utm_source=feed#about' }
  const replay = await Promise.all([create(alice, input, key), create(alice, input, key)])
  assert.deepEqual(replay.map(result => result.status).sort(), [200, 201])
  assert.equal(replay[0].data.id, replay[1].data.id)
  assert.equal((await create(alice, { ...input, title: 'Other' }, key)).error.code, 'IDEMPOTENCY_CONFLICT')
  const canonical = { ...input, postingUrl: 'https://CAREERS.example.test:443/jobs/apply?jobId=10' }
  const duplicate = await create(alice, canonical)
  assert.equal(duplicate.error.code, 'DUPLICATE_APPLICATION')
  assert.equal(duplicate.error.details.applicationId, replay[0].data.id)
  assert.equal((await create(bob, canonical, key)).status, 201)
  assert.equal((await create(alice, { ...input, postingUrl: canonical.postingUrl.replace('=10', '=11') })).status, 201)
  assert.equal((await create(alice, { ...input, postingUrl: 'https://careers.example.test/jobs' })).status, 201)
  assert.equal((await create(alice, { ...input, postingUrl: 'https://careers.example.test/jobs' })).status, 201)
  assert.equal((await create(alice, { ...input, postingUrl: 'https://careers.example.test/portal#/job/10' })).status, 201)
  assert.equal((await create(alice, { ...input, postingUrl: 'https://careers.example.test/portal#/job/11' })).status, 201)
  assert.equal((await create(alice, { ...input, postingUrl: 'https://linkedin.com/jobs/search/?currentJobId=123' })).status, 201)
  const linkedin = await create(alice, { ...input, postingUrl: 'https://www.linkedin.com/jobs/view/engineer-123/' })
  assert.equal(linkedin.error.code, 'DUPLICATE_APPLICATION')
  const searchResult = await create(alice, { ...input, postingUrl: 'https://www.linkedin.com/jobs/search-results/?currentJobId=123' })
  assert.equal(searchResult.error.code, 'DUPLICATE_APPLICATION')
  const concurrent = await Promise.all([create(alice, { ...input, postingUrl: 'https://example.test/jobs/77' }),
    create(alice, { ...input, postingUrl: 'https://example.test/jobs/77?utm_medium=share' })])
  assert.deepEqual(concurrent.map(result => result.status).sort(), [201, 409])
})

test('literal search combines with date, status, work mode and employment filters', async () => {
  for (const data of [
    { title: 'Alpha [role]', appliedOn: '2024-02-20', status: 'applied' },
    { title: 'Bravo [role]', appliedOn: '2024-02-10', status: 'interview' },
    { title: 'Charlie [role]', status: 'applied' },
    { title: 'Delta role', appliedOn: '2024-02-01', status: 'applied' },
  ]) {
    const result = await create(alice, { company: 'Filter Fixture', workMode: 'remote', employmentType: 'contract', ...data })
    assert.equal(result.status, 201)
  }
  const basePath = '/applications?search=%5Brole%5D&workMode=remote&employmentType=contract&status=applied&status=interview'
  const asc = await alice.send(basePath + '&sort=applied_oldest&limit=1')
  assert.equal(asc.data[0].title, 'Bravo [role]')
  assert.deepEqual([asc.meta.limit, asc.meta.total, asc.meta.totalPages], [1, 3, 3])
  const finalPage = await alice.send(basePath + '&sort=applied_oldest&limit=1&page=3')
  assert.equal(finalPage.data[0].appliedOn, null)
  const date = await alice.send(basePath + '&appliedFrom=2024-02-15&appliedTo=2024-02-21')
  assert.deepEqual(date.data.map(job => job.title), ['Alpha [role]'])
  const company = await alice.send('/applications?search=FILTER%20fixture&sort=title_desc')
  assert.deepEqual(company.data.map(job => job.title), ['Delta role', 'Charlie [role]', 'Bravo [role]', 'Alpha [role]'])
  assert.equal(company.meta.limit, 20)
})

test('archive and restore retain identity and history, while deletion recovers after a failed cleanup and restart', async ({ mock }) => {
  const input = { title: 'Archive Test', company: 'Lifecycle', postingUrl: 'https://example.test/job/archive' }
  const { data: created } = await create(alice, input)
  const archived = await change(alice, created, '/archive', { archived: true })
  assert.ok(archived.data.archivedAt)
  assert.equal((await alice.send('/applications?search=Lifecycle')).meta.total, 0)
  assert.equal((await alice.send('/applications?search=Lifecycle&archived=true')).meta.total, 1)
  assert.equal((await create(alice, input)).error.details.archived, true)
  for (const suffix of ['', '/activities']) assert.equal((await bob.send(item(created.id) + suffix)).status, 404)
  for (const suffix of ['', '/status', '/archive']) {
    const data = suffix === '/status' ? { status: 'applied' } : suffix === '/archive' ? { archived: false } : { title: 'Other' }
    assert.equal((await change(bob, archived.data, suffix, data)).status, 404)
  }
  assert.equal((await change(bob, archived.data, '', undefined, 'DELETE')).status, 404)
  const restored = await change(alice, archived.data, '/archive', { archived: false })
  assert.equal(restored.data.archivedAt, null)
  assert.deepEqual(new Set((await alice.send(item(created.id) + '/activities')).data.map(event => event.type)),
    new Set(['created', 'archived', 'restored']))
  const deleted = await change(alice, restored.data, '', undefined, 'DELETE')
  assert.equal(deleted.status, 202)
  assert.equal(deleted.data.status, 'pending')
  assert.equal((await alice.send(item(created.id))).status, 404)
  assert.equal((await alice.send(item(created.id) + '/activities')).status, 404)
  assert.equal((await create(alice, input)).status, 201)
  const stub = mock.method(ApplicationActivity, 'deleteMany', async () => { throw new Error('test purge failure') })
  try {
    await processDeletionTasks()
  } finally {
    stub.mock.restore()
  }
  const task = await DeletionTask.findById(deleted.data.id).lean()
  assert.equal(task.attempts, 1)
  assert.equal(await ApplicationActivity.countDocuments({ applicationId: created.id }), 3)
  await stop()
  await start()
  await processDeletionTasks({ now: new Date(Date.now() + 60000) })
  assert.equal(await DeletionTask.findById(deleted.data.id), null)
  assert.equal(await Application.findById(created.id), null)
  assert.equal(await ApplicationActivity.countDocuments({ applicationId: created.id }), 0)
})
