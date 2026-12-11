import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { randomBytes, randomUUID } from 'node:crypto'
import jwt from 'jsonwebtoken'
import bcrypt from 'bcrypt'
import mongoose from 'mongoose'
import { createApp } from '../src/app.js'
import { Session, User } from '../src/auth/models.js'
import { jobShape } from '../src/extraction/provider.js'

const origin = 'https://applytrack.test'
const secret = randomBytes(48).toString('base64url')
const config = { production: true, origin, secret }
const password = 'example password 1'
const nextPassword = 'example password 2'
let server
let base

function browser(root = base) {
  const cookies = new Map()
  const send = async (path, method = 'GET', data, headers = {}) => {
    const response = await fetch(root + '/api/v1' + path, {
      method,
      headers: { Origin: origin, Cookie: [...cookies].map(([name, value]) => name + '=' + value).join('; '),
        ...(data === undefined ? {} : { 'Content-Type': 'application/json' }), ...headers },
      body: data === undefined ? undefined : JSON.stringify(data),
    })
    const setCookies = response.headers.getSetCookie()
    for (const header of setCookies) {
      const [pair] = header.split(';')
      const [name, value] = pair.split('=')
      if (value) cookies.set(name, value)
      else cookies.delete(name)
    }
    return { status: response.status, cookies: setCookies, body: response.status === 204 ? null : await response.json() }
  }
  const write = async (path, data, method = 'POST') => {
    const csrf = await send('/auth/csrf')
    assert.equal(csrf.status, 200)
    return send(path, method, data, { 'X-CSRF-Token': csrf.body.data.token })
  }
  return { send, write, cookies }
}

function account() {
  return { displayName: 'Example User', email: randomUUID() + '@example.test', password }
}

async function register(client, input) {
  const result = await client.write('/auth/register', input)
  assert.equal(result.status, 201)
  return result.body.data
}

async function login(client, { email, password }) {
  return client.write('/auth/login', { email, password })
}

before(async () => {
  const uri = new URL(process.env.TEST_MONGO_URI)
  assert.equal(uri.pathname, '/applytrack_test', 'Use the dedicated testing database.')
  assert.notEqual(uri.pathname, new URL(process.env.MONGO_URI).pathname)
  await mongoose.connect(uri.href, { dbName: 'applytrack_test', serverSelectionTimeoutMS: 5000 })
  await Promise.all([User.init(), Session.init()])
  server = createApp(config, { bcryptCost: 4 }).listen(0, '127.0.0.1')
  await new Promise((resolve, reject) => server.once('listening', resolve).once('error', reject))
  base = 'http://127.0.0.1:' + server.address().port
})

after(async () => {
  if (server) await new Promise(resolve => server.close(resolve))
  if (mongoose.connection.readyState === 1) {
    const fixture = { email: /^[0-9a-f-]{36}@example\.test$/ }
    const owners = await User.distinct('_id', fixture)
    await Session.deleteMany({ ownerId: { $in: owners } })
    await User.deleteMany(fixture)
  }
  await mongoose.disconnect()
})

test('health and real MongoDB transaction rollback', async () => {
  const client = browser()
  assert.equal((await client.send('/health/live')).status, 200)
  assert.equal((await client.send('/health/ready')).status, 200)
  assert.equal((await client.send('/missing')).status, 404)
  const input = account()
  await assert.rejects(mongoose.connection.transaction(async transaction => {
    await User.create([{ displayName: input.displayName, email: input.email, passwordHash: 'fixture' }], { session: transaction })
    throw new Error('intentional rollback')
  }), /intentional rollback/)
  assert.equal(await User.exists({ email: input.email }), null)
})

test('strict validation, normalized unique email and password hashing', async () => {
  const input = account()
  const client = browser()
  assert.equal((await client.write('/auth/register', { ...input, ownerId: 'arbitrary' })).status, 422)
  assert.equal((await client.write('/auth/register', { ...input, password: '😀'.repeat(19) })).status, 422)
  const results = await Promise.all([
    client.write('/auth/register', input),
    browser().write('/auth/register', { ...input, email: ' ' + input.email.toUpperCase() + ' ' }),
  ])
  assert.deepEqual(results.map(result => result.status).sort(), [201, 409])
  const saved = await User.findOne({ email: input.email }).select('+passwordHash')
  assert.match(saved.passwordHash, /^\$2[ab]\$/)
  assert.equal(results.find(result => result.status === 201).body.data.passwordHash, undefined)
})

test('login, secure cookie, protected endpoints, logout and rejection of expired credentials', async () => {
  const client = browser()
  const input = account()
  await register(client, input)
  assert.equal((await client.send('/auth/me')).status, 401)
  assert.equal((await login(client, { ...input, password: 'wrong' })).status, 401)
  const result = await login(client, input)
  assert.equal(result.status, 200)
  const cookie = result.cookies.find(value => value.startsWith('__Host-applytrack='))
  for (const flag of ['HttpOnly', 'Secure', 'SameSite=Lax', 'Path=/']) assert.ok(cookie.includes(flag))
  assert.doesNotMatch(cookie, /Domain=/i)
  const authToken = client.cookies.get('__Host-applytrack')
  const claims = jwt.decode(authToken)
  const expired = jwt.sign({}, secret, {
    subject: claims.sub, jwtid: claims.jti, issuer: claims.iss, audience: claims.aud, expiresIn: -1,
  })
  const stale = browser()
  stale.cookies.set('__Host-applytrack', expired)
  assert.equal((await stale.send('/auth/me')).status, 401)
  assert.equal((await client.send('/auth/me')).body.data.user.email, input.email)
  assert.equal((await client.write('/auth/logout')).status, 204)
  client.cookies.set('__Host-applytrack', authToken)
  assert.equal((await client.send('/auth/me')).status, 401)
})

test('CSRF rejects missing headers, foreign origins and tokens bound to another session', async () => {
  const client = browser()
  const other = browser()
  const input = account()
  await register(client, input)
  assert.equal((await client.send('/auth/login', 'POST', input)).status, 403)
  await login(client, input)
  await login(other, input)
  const csrf = (await client.send('/auth/csrf')).body.data.token
  assert.equal((await client.send('/auth/logout', 'POST', undefined, { Origin: 'https://other.test', 'X-CSRF-Token': csrf })).status, 403)
  other.cookies.set('__Host-applytrack-csrf', csrf)
  assert.equal((await other.send('/auth/logout', 'POST', undefined, { 'X-CSRF-Token': csrf })).status, 403)
  assert.equal((await other.send('/auth/me')).status, 200)
})

test('active sessions are owner-only and revocable without a version header', async () => {
  const alice = browser()
  const aliceOther = browser()
  const bob = browser()
  const aliceInput = account()
  const bobInput = account()
  await register(alice, aliceInput)
  await register(bob, bobInput)
  await login(alice, aliceInput)
  await login(aliceOther, aliceInput)
  await login(bob, bobInput)
  const aliceSessions = (await alice.send('/auth/sessions')).body.data
  const bobSessions = (await bob.send('/auth/sessions')).body.data
  assert.equal(aliceSessions.length, 2)
  assert.equal(bobSessions.length, 1)
  assert.equal(aliceSessions.some(item => item.id === bobSessions[0].id), false)
  assert.equal((await alice.write('/auth/sessions/' + bobSessions[0].id, undefined, 'DELETE')).status, 404)
  assert.equal((await alice.write('/auth/sessions/' + aliceSessions.find(item => !item.current).id, undefined, 'DELETE')).status, 204)
  assert.equal((await aliceOther.send('/auth/me')).status, 401)
  assert.equal((await bob.send('/auth/me')).status, 200)
  assert.equal((await alice.write('/auth/sessions/' + aliceSessions.find(item => item.current).id, undefined, 'DELETE')).status, 204)
  assert.equal((await alice.send('/auth/me')).status, 401)
})

test('password change is atomic and rotates current credentials while revoking others', async () => {
  const client = browser()
  const other = browser()
  const input = account()
  await register(client, input)
  await login(client, input)
  await login(other, input)
  const previous = client.cookies.get('__Host-applytrack')
  assert.equal((await client.write('/auth/change-password', { currentPassword: 'wrong', newPassword: nextPassword })).status, 401)
  assert.equal((await client.write('/auth/change-password', { currentPassword: password, newPassword: nextPassword })).status, 200)
  assert.notEqual(client.cookies.get('__Host-applytrack'), previous)
  assert.equal((await client.send('/auth/me')).status, 200)
  assert.equal((await other.send('/auth/me')).status, 401)
  assert.equal((await login(other, input)).status, 401)
  assert.equal((await login(other, { ...input, password: nextPassword })).status, 200)
})

test('repeated failed sign-ins are limited by normalized email', async () => {
  const client = browser()
  const input = account()
  let result
  for (let attempt = 0; attempt <= 10; attempt += 1) {
    result = await login(client, { ...input, email: attempt % 2 ? input.email.toUpperCase() : input.email })
    assert.equal(result.status, attempt < 10 ? 401 : 429)
  }
})

test('repeated registration attempts are rate limited', async () => {
  const client = browser()
  let response
  for (let attempt = 0; attempt <= 15; attempt += 1) {
    response = await client.write('/auth/register', {})
    if (response.status === 429) break
    assert.equal(response.status, 422)
  }
  assert.equal(response.status, 429)
})

async function seedExtensionAccount(input) {
  const { displayName, email, password } = input
  return User.create({ displayName, email, passwordHash: await bcrypt.hash(password, 4) })
}

test('extension authorization enforces reauthentication, audience, scopes, expiry and revocation', async () => {
  const client = browser()
  const input = account()
  const user = await seedExtensionAccount(input)
  assert.equal((await login(client, input)).status, 200)
  const route = '/auth/extension-sessions'
  assert.equal((await client.send(route, 'POST', { currentPassword: password })).status, 403)
  assert.equal((await client.write(route, { currentPassword: 'wrong' })).status, 401)
  const issued = await client.write(route, { currentPassword: password })
  assert.equal(issued.status, 201)
  const { token } = issued.body.data
  const bearer = Authorization => browser().send('/extension/ping', 'GET', undefined, { Authorization: 'Bearer ' + Authorization })
  assert.equal((await bearer(token)).status, 200)
  const searchRoute = '/extension/extract-job'
  const jobSearch = { jobUrl: 'https://www.linkedin.com/jobs/view/123/', consent: true }
  const search = (credential, data = jobSearch) => browser().send(searchRoute, 'POST', data,
    credential ? { Authorization: 'Bearer ' + credential } : {})
  assert.equal((await search()).status, 401)
  assert.equal((await search(token, { ...jobSearch, resume: 'private' })).status, 422)
  assert.equal((await search(token, { ...jobSearch, jobUrl: 'http://127.0.0.1/jobs/private' })).status, 422)
  assert.equal((await search(token)).body.error.code, 'AI_DISABLED')
  for (let attempt = 0; attempt < 3; attempt++) assert.equal((await search(token)).status, 503)
  assert.equal((await search(token)).body.error.code, 'AI_RATE_LIMIT')
  assert.equal((await bearer(token + 'bad')).status, 401)
  assert.equal((await bearer(client.cookies.get('__Host-applytrack'))).status, 401)
  const claims = jwt.decode(token)
  const expired = jwt.sign({}, secret, {
    audience: claims.aud, issuer: claims.iss, subject: claims.sub, jwtid: claims.jti, expiresIn: -1,
  })
  assert.equal((await bearer(expired)).status, 401)
  assert.equal((await browser().send('/auth/me', 'GET', undefined, { Cookie: '__Host-applytrack=' + token })).status, 401)
  assert.equal((await browser().send('/resumes', 'GET', undefined, { Authorization: 'Bearer ' + token })).status, 401)
  const session = await Session.findOne({ ownerId: user.id, kind: 'extension' })
  await Session.updateOne({ _id: session.id }, { scopes: ['duplicates:check'] })
  const restricted = await browser().send('/extension/applications', 'POST', { company: 'Acme', title: 'Developer' },
    { Authorization: 'Bearer ' + token, 'Idempotency-Key': randomUUID() })
  assert.equal(restricted.status, 403)
  assert.equal((await search(token)).body.error.code, 'SCOPE_DENIED')
  assert.equal((await client.write('/auth/sessions/' + session.id, undefined, 'DELETE')).status, 204)
  assert.equal((await bearer(token)).status, 401)
  assert.equal((await search(token)).status, 401)
})

test('scoped extraction sends only a normalized public job identity to its provider', async () => {
  const normalized = 'https://www.linkedin.com/jobs/view/123/'
  const extracted = Object.fromEntries(Object.keys(jobShape).map(field => [field, null]))
  const mock = createApp(config, { bcryptCost: 4, extractionProvider: async target => {
    assert.deepEqual(target, { platform: 'LinkedIn', externalJobId: '123', normalizedJobUrl: normalized, identity: normalized })
    return { result: { matchStatus: 'exact_match', job: { ...extracted, title: 'Engineer' },
      fieldSources: { ...extracted, title: normalized } }, sourceUrls: [normalized] }
  } }).listen(0, '127.0.0.1')
  await new Promise((resolve, reject) => mock.once('listening', resolve).once('error', reject))
  try {
    const client = browser('http://127.0.0.1:' + mock.address().port)
    const input = account()
    await seedExtensionAccount(input)
    assert.equal((await login(client, input)).status, 200)
    const issued = await client.write('/auth/extension-sessions', { currentPassword: password })
    const result = await client.send('/extension/extract-job', 'POST', {
      jobUrl: normalized + '?email=private@example.test&trackingId=private', consent: true,
    }, { Authorization: 'Bearer ' + issued.body.data.token })
    assert.equal(result.status, 200)
    assert.equal(result.body.data.matchStatus, 'exact_match')
    assert.deepEqual(result.body.data.job, { title: 'Engineer' })
  } finally {
    await new Promise(resolve => mock.close(resolve))
  }
})

test('extension saves through the application service with ownership, duplicate checks and idempotent replay', async () => {
  const client = browser()
  const input = account()
  const user = await seedExtensionAccount(input)
  assert.equal((await login(client, input)).status, 200)
  const other = browser()
  const otherInput = account()
  await seedExtensionAccount(otherInput)
  assert.equal((await login(other, otherInput)).status, 200)
  const pair = async accountClient => (await accountClient.write('/auth/extension-sessions', { currentPassword: password })).body.data.token
  const token = await pair(client)
  const otherToken = await pair(other)
  const headers = { Authorization: 'Bearer ' + token, 'Idempotency-Key': randomUUID() }
  const path = '/extension/applications'
  const job = { company: 'Example Inc.', title: 'Developer', postingUrl: 'https://example.test/jobs/' + randomUUID() }
  try {
    assert.equal((await browser().send(path, 'POST', { ...job, ownerId: user.id }, headers)).status, 422)
    assert.equal((await browser().send(path, 'POST', { ...job, origin: 'web' }, headers)).status, 422)
    const saved = await browser().send(path, 'POST', { ...job, description: '<b>plain text</b>' }, headers)
    assert.equal(saved.status, 201)
    const { id } = saved.body.data
    assert.equal(saved.body.data.description, undefined)
    assert.equal((await browser().send(path + '/' + id, 'GET', undefined, headers)).status, 200)
    assert.equal((await browser().send(path + '/' + id, 'GET', undefined, { Authorization: 'Bearer ' + otherToken })).status, 404)
    const replay = await browser().send(path, 'POST', { ...job, description: '<b>plain text</b>' }, headers)
    assert.equal(replay.status, 200)
    assert.equal(replay.body.data.id, id)
    const matched = await browser().send(path + '/duplicate-check', 'POST', job, headers)
    assert.equal(matched.body.data.confirmed[0].id, id)
    assert.equal((await browser().send(path, 'POST', job, { ...headers, 'Idempotency-Key': randomUUID() })).status, 409)
    assert.equal((await client.send('/applications/' + id)).body.data.origin, 'extension')
    assert.equal((await client.send('/applications/' + id + '/activities')).body.data[0].type, 'created')
    assert.equal((await browser().send('/extension/session', 'DELETE', undefined, headers)).status, 204)
    assert.equal((await browser().send('/extension/ping', 'GET', undefined, headers)).status, 401)
  } finally {
    const { Application, ApplicationActivity, IdempotencyReceipt } = await import('../src/applications/models.js')
    await Promise.all([Application, ApplicationActivity, IdempotencyReceipt].map(model => model.deleteMany({ ownerId: user.id })))
  }
})
