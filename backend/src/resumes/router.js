import { Router } from 'express'
import { z } from 'zod'
import { HttpError, readVersion, respond, validate } from '../http.js'
import { boolQuery, objectId, pagination } from '../scheduling/validation.js'
import { changeResume, downloadResume, getResume, listResumes, resumeView, storeResume } from './service.js'
import { receivePdf } from './upload.js'

const query = z.strictObject({ ...pagination, archived: boolQuery.optional(), eligible: boolQuery.optional() })
const edits = z.strictObject({ name: z.string().trim().min(1).max(100).optional(), archived: z.boolean().optional() })
export function resumeRouter(auth, storage) {
  const router = Router()
  router.use(auth.originGuard, auth.requireSession, (req, res, next) => {
    if (['GET', 'HEAD'].includes(req.method)) return next()
    auth.requireCsrf(req, res, next)
  })
  router.param('id', (req, res, next, id) => {
    if (!objectId.safeParse(id).success) throw new HttpError(400, 'INVALID_ID', 'Invalid resume ID.')
    next()
  })
  const owner = req => req.auth.user.id
  router.get('/', async (req, res) => {
    const { data, meta } = await listResumes(owner(req), validate(query, req.query))
    respond(res, data, 200, meta)
  })
  router.post('/', async (req, res) => {
    const data = await receivePdf(req, file => storeResume(owner(req), file, storage))
    res.location('/api/v1/resumes/' + data.id)
    respond(res, data, 202)
  })
  router.get('/:id', async (req, res) => respond(res, resumeView(await getResume(owner(req), req.params.id))))
  router.get('/:id/file', async (req, res) => {
    const { filename, bytes } = await downloadResume(owner(req), req.params.id, storage)
    res.attachment(filename).type('application/pdf').send(bytes)
  })
  router.patch('/:id', async (req, res) => respond(res,
    await changeResume(owner(req), req.params.id, readVersion(req), validate(edits, req.body))))
  router.delete('/:id', async (req, res) => respond(res, await changeResume(owner(req), req.params.id, readVersion(req), {}, true), 202))
  return router
}
