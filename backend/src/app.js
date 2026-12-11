import { randomUUID } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import express from 'express'
import helmet from 'helmet'
import cookieParser from 'cookie-parser'
import mongoose from 'mongoose'
import { extensionRouter } from './auth/extension.js'
import { authRouter } from './auth/router.js'
import { applicationRouter } from './applications/router.js'
import { schedulingRouter } from './scheduling/router.js'
import { notesRouter } from './notes/router.js'
import { resumeRouter } from './resumes/router.js'
import { runtimeStorage } from './resumes/storage.js'
import { dashboardRouter } from './dashboard/router.js'
import { errorHandler, HttpError, respond } from './http.js'

export function createApp(config, options) {
  const app = express()
  app.disable('x-powered-by')
  app.use((req, res, next) => {
    res.locals.requestId = randomUUID()
    res.set('X-Request-Id', res.locals.requestId)
    next()
  })
  app.use(helmet({
    strictTransportSecurity: config.production ? undefined : false,
    contentSecurityPolicy: config.production ? undefined : { directives: { upgradeInsecureRequests: null } },
  }))
  app.use(['/api/v1/applications', '/api/v1/interviews', '/api/v1/extension/applications'], express.json({ limit: '384kb' }))
  app.use(express.json({ limit: '32kb' }))
  app.use(cookieParser())
  app.get('/api/v1/health/live', (req, res) => respond(res, { status: 'ok' }))
  app.get('/api/v1/health/ready', async (req, res) => {
    if (mongoose.connection.readyState !== 1) throw new HttpError(503, 'DB_UNAVAILABLE', 'Database is unavailable.')
    try {
      await mongoose.connection.db.command({ ping: 1 }, { timeoutMS: 2000 })
    } catch {
      throw new HttpError(503, 'DB_UNAVAILABLE', 'Database is unavailable.')
    }
    respond(res, { status: 'ready' })
  })
  const auth = authRouter(config, options)
  app.use('/api/v1/auth', auth.router)
  app.use('/api/v1/extension', extensionRouter(config, options?.extractionProvider))
  app.use('/api/v1', schedulingRouter(auth))
  app.use('/api/v1', notesRouter(auth))
  app.use('/api/v1/resumes', resumeRouter(auth, options?.resumeStorage ?? runtimeStorage(mongoose.connection.name)))
  app.use('/api/v1/dashboard', dashboardRouter(auth))
  app.use('/api/v1/applications', applicationRouter(auth))
  app.use('/api', () => { throw new HttpError(404, 'NOT_FOUND', 'API route not found.') })
  const frontend = fileURLToPath(new URL('../../frontend/dist/', import.meta.url))
  app.use(express.static(frontend))
  app.get('/{*path}', (req, res, next) => {
    if (!req.accepts('html')) return next()
    res.sendFile('index.html', { root: frontend }, error => {
      if (error) next(error.status === 404 ? undefined : error)
    })
  })
  app.use(() => { throw new HttpError(404, 'NOT_FOUND', 'Page not found.') })
  app.use(errorHandler)
  return app
}
