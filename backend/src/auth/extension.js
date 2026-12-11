import { createHash, randomBytes } from 'node:crypto'
import { Router } from 'express'
import { rateLimit } from 'express-rate-limit'
import jwt from 'jsonwebtoken'
import mongoose from 'mongoose'
import { z } from 'zod'
import { Session, User } from './models.js'
import { HttpError, readIdempotencyKey, respond, validate } from '../http.js'
import { createSchema, duplicateSchema } from '../applications/validation.js'
import { createApplication, getApplication, publicApplication } from '../applications/service.js'
import { checkDuplicates } from '../applications/duplicates.js'
import { createExtractionService, extractionInput } from '../extraction/service.js'

const audience = 'applytrack-extension'
const lifetime = 86400
const scopes = ['applications:write', 'applications:read-summary', 'duplicates:check', 'jobs:extract']
const hash = value => createHash('sha256').update(value).digest('hex')
const unauthorized = () => new HttpError(401, 'EXTENSION_SESSION_REQUIRED', 'Extension access expired, was revoked, or is invalid. Pair again.')

export async function issueExtensionSession(user, secret) {
  const jti = randomBytes(32).toString('base64url')
  const session = await Session.create({
    ownerId: user.id, authVersion: user.authVersion, tokenHash: hash(jti),
    kind: 'extension', scopes, userAgent: 'ApplyTrack Chrome extension',
    expiresAt: new Date(Date.now() + lifetime * 1000),
  })
  const token = jwt.sign({}, secret, {
    algorithm: 'HS256', issuer: 'applytrack', audience, subject: user.id, jwtid: jti, expiresIn: lifetime,
  })
  return { token, expiresAt: session.expiresAt }
}

export function extensionRouter(config, extractionProvider) {
  const router = Router()
  const extraction = createExtractionService(config.aiSearch, extractionProvider)
  router.use(async (req, res, next) => {
    res.set('Cache-Control', 'no-store')
    const token = /^Bearer ([\w.-]+)$/.exec(req.get('Authorization') ?? '')?.[1]
    let claims
    try {
      claims = jwt.verify(token, config.secret, { algorithms: ['HS256'], issuer: 'applytrack', audience })
    } catch {
      throw unauthorized()
    }
    if (!mongoose.isObjectIdOrHexString(claims.sub) || typeof claims.jti !== 'string') throw unauthorized()
    const session = await Session.findOne({
      ownerId: claims.sub, tokenHash: hash(claims.jti), kind: 'extension',
      revokedAt: null, expiresAt: { $gt: new Date() },
    })
    if (!session) throw unauthorized()
    const user = await User.findOne({ _id: claims.sub, authVersion: session.authVersion })
    if (!user) throw unauthorized()
    req.auth = { user, session }
    next()
  })

  const requireScope = scope => (req, res, next) => {
    if (!req.auth.session.scopes.includes(scope)) throw new HttpError(403, 'SCOPE_DENIED', 'This extension session lacks permission.')
    next()
  }
  router.get('/ping', (req, res) => {
    const { session } = req.auth
    respond(res, { expiresAt: session.expiresAt, scopes: session.scopes, accountId: req.auth.user.id,
      aiSearch: extraction.available })
  })
  const extractionLimit = rateLimit({
    windowMs: 60000, limit: 6, keyGenerator: req => req.auth.user.id,
    handler: (_req, _res, next) => next(new HttpError(429, 'AI_RATE_LIMIT', 'Too many searches. Wait a minute and try again.')),
  })
  router.post('/extract-job', requireScope('jobs:extract'), extractionLimit, async (req, res) => {
    respond(res, await extraction.extract(validate(extractionInput, req.body)))
  })
  router.delete('/session', async (req, res) => {
    await Session.updateOne({ _id: req.auth.session.id }, { $set: { revokedAt: new Date() } })
    res.status(204).end()
  })
  router.post('/applications/duplicate-check', requireScope('duplicates:check'), async (req, res) => {
    const input = validate(duplicateSchema.omit({ excludeApplicationId: true }), req.body)
    respond(res, await checkDuplicates(req.auth.user.id, input))
  })
  router.post('/applications', requireScope('applications:write'), async (req, res) => {
    const schema = createSchema(req.auth.user.settings.timeZone).omit({ resumeId: true, contacts: true }).extend({
      externalPostingId: z.string().trim().min(1).max(200).nullable().optional(),
    })
    const { job, replayed } = await createApplication(
      req.auth.user.id, validate(schema, req.body), readIdempotencyKey(req), undefined, 'extension',
    )
    respond(res, publicApplication(job, false), replayed ? 200 : 201, { replayed })
  })
  router.get('/applications/:id', requireScope('applications:read-summary'), async (req, res) => {
    if (!mongoose.isObjectIdOrHexString(req.params.id)) throw new HttpError(400, 'INVALID_ID', 'Invalid application ID.')
    respond(res, publicApplication(await getApplication(req.auth.user.id, req.params.id), false))
  })
  return router
}
