import { Router } from 'express'
import mongoose from 'mongoose'
import { HttpError, respond, validate } from '../http.js'
import { archiveSchema, createSchema, editSchema, listQuery, statusSchema, timelineQuery } from './validation.js'
import {
  createApplication, editApplication, getApplication, listActivities, listApplications,
  publicApplication, queueDeletion, setArchived, updateStatus,
} from './service.js'

function readVersion(req) {
  const header = req.get('If-Match')
  if (!header) throw new HttpError(428, 'VERSION_REQUIRED', 'Include the application version.')
  const value = /^(?:([1-9]\d*)|"([1-9]\d*)")$/.exec(header)
  const version = Number(value?.[1] ?? value?.[2])
  if (!Number.isSafeInteger(version)) throw new HttpError(400, 'INVALID_VERSION', 'Enter a valid application version.')
  return version
}

export function applicationRouter({ originGuard, requireSession, requireCsrf }) {
  const router = Router()
  const owner = req => req.auth.user.id
  const zone = req => req.auth.user.settings.timeZone || 'UTC'
  router.use(originGuard, requireSession, (req, res, next) => {
    if (['GET', 'HEAD'].includes(req.method)) return next()
    requireCsrf(req, res, next)
  })
  router.param('id', (req, res, next, id) => {
    if (!mongoose.isObjectIdOrHexString(id)) throw new HttpError(400, 'INVALID_ID', 'Invalid application ID.')
    next()
  })

  router.get('/', async (req, res) => {
    const result = await listApplications(owner(req), validate(listQuery, req.query))
    respond(res, result.data, 200, result.meta)
  })

  router.post('/', async (req, res) => {
    const key = req.get('Idempotency-Key') ?? ''
    if (!/^[\w-]{16,128}$/.test(key)) {
      throw new HttpError(400, 'INVALID_IDEMPOTENCY_KEY', 'Include a valid request key (16–128 letters, digits, underscores or hyphens).')
    }
    const { job, replayed } = await createApplication(owner(req), validate(createSchema(zone(req)), req.body), key)
    respond(res, publicApplication(job), replayed ? 200 : 201, { replayed })
  })

  router.get('/:id', async (req, res) => {
    respond(res, publicApplication(await getApplication(owner(req), req.params.id)))
  })

  router.patch('/:id', async (req, res) => {
    const job = await editApplication(owner(req), req.params.id, readVersion(req), validate(editSchema(zone(req)), req.body))
    respond(res, publicApplication(job))
  })

  router.patch('/:id/status', async (req, res) => {
    const job = await updateStatus(owner(req), req.params.id, readVersion(req), validate(statusSchema(zone(req)), req.body))
    respond(res, publicApplication(job))
  })

  router.patch('/:id/archive', async (req, res) => {
    const { archived } = validate(archiveSchema, req.body)
    const job = await setArchived(owner(req), req.params.id, readVersion(req), archived)
    respond(res, publicApplication(job))
  })

  router.delete('/:id', async (req, res) => {
    respond(res, await queueDeletion(owner(req), req.params.id, readVersion(req)), 202)
  })

  router.get('/:id/activities', async (req, res) => {
    const result = await listActivities(owner(req), req.params.id, validate(timelineQuery, req.query))
    respond(res, result.data, 200, result.meta)
  })
  return router
}
