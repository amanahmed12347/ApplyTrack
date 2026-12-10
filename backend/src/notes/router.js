import { Router } from 'express'
import { z } from 'zod'
import { HttpError, readIdempotencyKey, readVersion, respond, validate } from '../http.js'
import { boolQuery, bounds, objectId, pagination } from '../scheduling/validation.js'
import { addNote, changeNote, getNote, listNotes } from './service.js'
import { cancelNote, completeNote, createNote, followStates, noteKinds, patchNote } from './validation.js'

const listQuery = z.strictObject({
  ...pagination, kind: z.enum(noteKinds).optional(), state: z.enum(followStates).optional(), excludeFollowUps: boolQuery.optional(),
})
const followQuery = z.strictObject({ ...pagination, ...bounds, state: z.enum(followStates).optional(), overdue: boolQuery.optional() })
  .refine(value => !value.from || !value.to || value.from <= value.to, 'Choose an ordered date range.')

export function notesRouter(auth) {
  const router = Router()
  for (const path of ['/applications/:applicationId/notes', '/notes', '/follow-ups']) {
    router.use(path, auth.originGuard, auth.requireSession, (req, res, next) => {
      if (['GET', 'HEAD'].includes(req.method)) return next()
      auth.requireCsrf(req, res, next)
    })
  }
  function identifier(req, res, next, id) {
    if (!objectId.safeParse(id).success) throw new HttpError(400, 'INVALID_ID', 'Invalid item ID.')
    next()
  }
  router.param('id', identifier)
  router.param('applicationId', identifier)
  const owner = req => req.auth.user.id
  router.get('/applications/:applicationId/notes', async (req, res) => {
    const result = await listNotes(owner(req), validate(listQuery, req.query), req.params.applicationId)
    respond(res, result.data, 200, result.meta)
  })
  router.post('/applications/:applicationId/notes', async (req, res) => {
    const input = validate(createNote, req.body)
    const result = await addNote(owner(req), req.params.applicationId.toLowerCase(), input,
      readIdempotencyKey(req))
    respond(res, result.value, result.replayed ? 200 : 201, { replayed: result.replayed })
  })
  router.get('/follow-ups', async (req, res) => {
    const result = await listNotes(owner(req), validate(followQuery, req.query))
    respond(res, result.data, 200, result.meta)
  })
  router.get('/notes/:id', async (req, res) => respond(res, await getNote(owner(req), req.params.id)))
  router.patch('/notes/:id', async (req, res) => respond(res,
    await changeNote(owner(req), req.params.id, readVersion(req), validate(patchNote, req.body))))
  router.delete('/notes/:id', async (req, res) => {
    await changeNote(owner(req), req.params.id, readVersion(req), {}, 'delete')
    res.status(204).end()
  })
  router.post('/notes/:id/complete', async (req, res) => respond(res,
    await changeNote(owner(req), req.params.id, readVersion(req), validate(completeNote, req.body ?? {}), 'complete')))
  router.post('/notes/:id/cancel', async (req, res) => respond(res,
    await changeNote(owner(req), req.params.id, readVersion(req), validate(cancelNote, req.body ?? {}), 'cancel')))
  return router
}
