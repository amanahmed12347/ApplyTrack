import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import { Router } from 'express'
import { rateLimit } from 'express-rate-limit'
import bcrypt from 'bcrypt'
import jwt from 'jsonwebtoken'
import mongoose from 'mongoose'
import { z } from 'zod'
import { HttpError, respond, validate } from '../http.js'
import { Session, User } from './models.js'
import { issueExtensionSession } from './extension.js'

const duration = 24 * 60 * 60
const csrfDuration = 30 * 60
const tokenOptions = { algorithm: 'HS256', issuer: 'applytrack', audience: 'applytrack-web' }
const hash = value => createHash('sha256').update(value).digest('hex')
const newToken = () => randomBytes(32).toString('base64url')
const unauthorized = () => new HttpError(401, 'SIGN_IN_REQUIRED', 'Sign in to continue.')
const wrongCredentials = () => new HttpError(401, 'INVALID_CREDENTIALS', 'Email or password is incorrect.')
const email = z.string().trim().toLowerCase().max(254).pipe(z.email('Enter a valid email address.'))
const passwordInput = z.string().min(1, 'Enter your password.').refine(
  value => Buffer.byteLength(value, 'utf8') <= 72 && !value.includes('\0'),
  'Use at most 72 UTF-8 bytes and no null characters.',
)
const password = passwordInput.refine(value => Array.from(value).length >= 12, 'Use at least 12 characters.')
const loginSchema = z.strictObject({ email, password: passwordInput })
const registerSchema = z.strictObject({ displayName: z.string().trim().min(1).max(100), email, password })
const changeSchema = z.strictObject({ currentPassword: passwordInput, newPassword: password })
const pageSchema = z.strictObject({
  page: z.string().regex(/^[1-9]\d{0,3}$/).transform(Number).optional().default(1),
})
const publicUser = user => ({ id: user.id, displayName: user.displayName, email: user.email, settings: user.settings })
const sessionResult = (user, session) => ({ user: publicUser(user), expiresAt: session.expiresAt })

export function authRouter(config, { bcryptCost = 12 } = {}) {
  const router = Router()
  const cookie = config.production ? '__Host-applytrack' : 'applytrack'
  const csrfCookie = config.production ? '__Host-applytrack-csrf' : 'applytrack-csrf'
  const cookieOptions = { httpOnly: true, secure: config.production, sameSite: 'lax', path: '/' }
  const dummyHash = bcrypt.hash(newToken(), bcryptCost)

  function originGuard(req, res, next) {
    res.set('Cache-Control', 'no-store')
    if (!['GET', 'HEAD'].includes(req.method) && req.get('Origin') !== config.origin) {
      return next(new HttpError(403, 'ORIGIN_DENIED', 'Request origin is not allowed.'))
    }
    next()
  }
  router.use(originGuard)

  function claims(req) {
    try {
      const token = jwt.verify(req.cookies[cookie], config.secret, {
        algorithms: [tokenOptions.algorithm], issuer: tokenOptions.issuer, audience: tokenOptions.audience,
      })
      if (mongoose.isObjectIdOrHexString(token.sub) && typeof token.jti === 'string') return token
    } catch {
      // Missing, invalid and expired credentials share one public response.
    }
    return null
  }

  function csrfSignature(payload, binding) {
    return createHmac('sha256', config.secret).update('csrf\n' + binding + '\n' + payload).digest('base64url')
  }

  function validCsrf(token, binding) {
    const match = /^([\w-]{43}\.\d{10})\.([\w-]{43})$/.exec(token)
    if (!match || Number(match[1].split('.')[1]) <= Date.now() / 1000) return false
    const expected = csrfSignature(match[1], binding)
    return timingSafeEqual(Buffer.from(expected), Buffer.from(match[2]))
  }

  router.get('/csrf', (req, res) => {
    if (req.get('Origin') && req.get('Origin') !== config.origin) {
      throw new HttpError(403, 'ORIGIN_DENIED', 'Request origin is not allowed.')
    }
    const binding = claims(req)?.jti ?? 'preauth'
    const existing = req.cookies[csrfCookie] ?? ''
    if (validCsrf(existing, binding)) return respond(res, { token: existing })
    const payload = newToken() + '.' + (Math.floor(Date.now() / 1000) + csrfDuration)
    const token = payload + '.' + csrfSignature(payload, binding)
    res.cookie(csrfCookie, token, { ...cookieOptions, maxAge: csrfDuration * 1000 })
    respond(res, { token })
  })

  function requireCsrf(req, res, next) {
    const token = req.get('X-CSRF-Token') ?? ''
    if (token === req.cookies[csrfCookie] && validCsrf(token, claims(req)?.jti ?? 'preauth')) {
      return next()
    }
    throw new HttpError(403, 'CSRF_INVALID', 'Security token expired. Try again.')
  }

  async function requireSession(req, res, next) {
    const token = claims(req)
    if (!token) throw unauthorized()
    const session = await Session.findOne({
      kind: { $ne: 'extension' }, tokenHash: hash(token.jti), ownerId: token.sub, revokedAt: null, expiresAt: { $gt: new Date() },
    })
    if (!session) throw unauthorized()
    const user = await User.findOne({ _id: token.sub, authVersion: session.authVersion })
    if (!user) throw unauthorized()
    req.auth = { user, session }
    next()
  }

  function issueCookie(res, user, issued) {
    const token = jwt.sign({}, config.secret, {
      ...tokenOptions, subject: user.id, jwtid: issued.jti, expiresIn: duration,
    })
    res.cookie(cookie, token, { ...cookieOptions, maxAge: duration * 1000 })
    res.clearCookie(csrfCookie, cookieOptions)
  }

  async function createSession(user, req, transaction) {
    const jti = newToken()
    const [session] = await Session.create([{
      ownerId: user.id, tokenHash: hash(jti), authVersion: user.authVersion,
      expiresAt: new Date(Date.now() + duration * 1000),
      userAgent: (req.get('User-Agent') || 'Unknown browser').slice(0, 250),
    }], { session: transaction })
    return { session, jti }
  }

  const limiter = (limit, extra = {}) => rateLimit({
    windowMs: 15 * 60 * 1000, limit, standardHeaders: 'draft-8', legacyHeaders: false,
    handler() { throw new HttpError(429, 'RATE_LIMITED', 'Too many attempts. Try again later.') },
    ...extra,
  })
  const loginByEmail = limiter(10, { keyGenerator: req => hash(req.credentials.email), skipSuccessfulRequests: true })

  router.post('/register', limiter(15), requireCsrf, async (req, res) => {
    const data = validate(registerSchema, req.body)
    const user = await User.create({
      displayName: data.displayName, email: data.email, passwordHash: await bcrypt.hash(data.password, bcryptCost),
    })
    respond(res, publicUser(user), 201)
  })

  router.post('/login', limiter(35), requireCsrf, (req, res, next) => {
    req.credentials = validate(loginSchema, req.body)
    next()
  }, loginByEmail, async (req, res) => {
    const user = await User.findOne({ email: req.credentials.email }).select('+passwordHash')
    if (!await bcrypt.compare(req.credentials.password, user?.passwordHash ?? await dummyHash) || !user) {
      throw wrongCredentials()
    }
    const issued = await createSession(user, req)
    issueCookie(res, user, issued)
    respond(res, sessionResult(user, issued.session))
  })

  router.get('/me', requireSession, (req, res) => {
    respond(res, sessionResult(req.auth.user, req.auth.session))
  })

  router.post('/logout', requireCsrf, async (req, res) => {
    const token = claims(req)
    if (token) await Session.updateOne(
      { ownerId: token.sub, tokenHash: hash(token.jti), revokedAt: null },
      { $set: { revokedAt: new Date() } },
    )
    res.clearCookie(cookie, cookieOptions)
    res.clearCookie(csrfCookie, cookieOptions)
    res.status(204).end()
  })

  router.get('/sessions', requireSession, async (req, res) => {
    const { page } = validate(pageSchema, req.query)
    const { user, session } = req.auth
    const filter = {
      ownerId: user.id, revokedAt: null, expiresAt: { $gt: new Date() }, authVersion: user.authVersion,
    }
    const limit = 20
    const [sessions, total] = await Promise.all([
      Session.find(filter).sort({ createdAt: -1, _id: -1 }).skip((page - 1) * limit).limit(limit),
      Session.countDocuments(filter),
    ])
    respond(res, sessions.map(item => ({
      id: item.id, current: item.id === session.id, userAgent: item.userAgent, kind: item.kind,
      createdAt: item.createdAt, expiresAt: item.expiresAt,
    })), 200, { page, limit, total, totalPages: Math.ceil(total / limit) })
  })

  router.post('/extension-sessions', limiter(15), requireCsrf, requireSession, async (req, res) => {
    const { currentPassword } = validate(z.strictObject({ currentPassword: passwordInput }), req.body)
    const user = await User.findById(req.auth.user.id).select('+passwordHash')
    if (!user || user.authVersion !== req.auth.session.authVersion || !await bcrypt.compare(currentPassword, user.passwordHash)) {
      throw new HttpError(401, 'INVALID_PASSWORD', 'The current password is incorrect.')
    }
    respond(res, await issueExtensionSession(user, config.secret), 201)
  })

  router.delete('/sessions/:id', requireCsrf, requireSession, async (req, res) => {
    if (!mongoose.isObjectIdOrHexString(req.params.id)) throw new HttpError(400, 'INVALID_ID', 'Invalid session ID.')
    const result = await Session.updateOne({
      _id: req.params.id, ownerId: req.auth.user.id, authVersion: req.auth.user.authVersion,
      revokedAt: null, expiresAt: { $gt: new Date() },
    }, { $set: { revokedAt: new Date() } })
    if (!result.matchedCount) throw new HttpError(404, 'SESSION_NOT_FOUND', 'This session is no longer active.')
    if (req.params.id.toLowerCase() === req.auth.session.id) {
      res.clearCookie(cookie, cookieOptions)
      res.clearCookie(csrfCookie, cookieOptions)
    }
    res.status(204).end()
  })

  router.post('/change-password', limiter(20), requireCsrf, requireSession, async (req, res) => {
    const { currentPassword, newPassword } = validate(changeSchema, req.body)
    const user = await User.findById(req.auth.user.id).select('+passwordHash')
    if (!user || !await bcrypt.compare(currentPassword, user.passwordHash)) {
      throw new HttpError(401, 'INVALID_PASSWORD', 'The current password is incorrect.')
    }
    if (await bcrypt.compare(newPassword, user.passwordHash)) {
      throw new HttpError(422, 'INVALID_INPUT', 'Choose a different password.', [
        { path: 'newPassword', message: 'Choose a different password.' },
      ])
    }
    const passwordHash = await bcrypt.hash(newPassword, bcryptCost)
    const issued = await mongoose.connection.transaction(async transaction => {
      const updated = await User.findOneAndUpdate({
        _id: user.id, authVersion: req.auth.session.authVersion,
      }, { $set: { passwordHash }, $inc: { authVersion: 1 } }, { returnDocument: 'after', session: transaction })
      if (!updated) throw unauthorized()
      const revoked = await Session.updateOne({
        _id: req.auth.session.id, revokedAt: null, expiresAt: { $gt: new Date() },
      }, { $set: { revokedAt: new Date() } }, { session: transaction })
      if (!revoked.matchedCount) throw unauthorized()
      await Session.updateMany({ ownerId: user.id, revokedAt: null },
        { $set: { revokedAt: new Date() } }, { session: transaction })
      return { user: updated, ...await createSession(updated, req, transaction) }
    })
    issueCookie(res, issued.user, issued)
    respond(res, sessionResult(issued.user, issued.session))
  })

  return { router, originGuard, requireSession, requireCsrf }
}
