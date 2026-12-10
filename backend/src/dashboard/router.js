import { Router } from 'express'
import { z } from 'zod'
import { HttpError, respond, validate } from '../http.js'
import { boolQuery } from '../scheduling/validation.js'
import { commitments, monthly, recent, summary } from './analytics.js'

const dates = {
  appliedFrom: z.iso.date().optional(), appliedTo: z.iso.date().optional(), includeArchived: boolQuery.optional(),
}
const ordered = data => !(data.appliedFrom && data.appliedTo && data.appliedFrom > data.appliedTo)
const summaryQuery = z.strictObject(dates).refine(ordered, 'Start date must be before or equal to end date.')
const monthlyQuery = z.strictObject({
  ...dates, months: z.string().regex(/^[1-9]\d?$/).transform(Number).pipe(z.number().max(24)).optional().default(6),
}).refine(ordered, 'Start date must be before or equal to end date.')
const empty = z.strictObject({})

export function dashboardRouter(auth) {
  const router = Router()
  router.use(auth.originGuard, auth.requireSession)
  router.get('/summary', async (req, res) => respond(res, await summary(req.auth.user.id, validate(summaryQuery, req.query))))
  router.get('/monthly', async (req, res) => {
    const data = await monthly(req.auth.user.id, validate(monthlyQuery, req.query), req.auth.user.settings.timeZone || 'UTC')
    if (!data) throw new HttpError(422, 'INVALID_RANGE', 'Choose a range of at most 24 months.')
    respond(res, data)
  })
  router.get('/recent', async (req, res) => {
    validate(empty, req.query)
    respond(res, await recent(req.auth.user.id))
  })
  router.get('/commitments', async (req, res) => {
    validate(empty, req.query)
    respond(res, await commitments(req.auth.user.id))
  })
  return router
}
