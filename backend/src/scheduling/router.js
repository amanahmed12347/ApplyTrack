import { Router } from 'express'
import { z } from 'zod'
import { Temporal } from '@js-temporal/polyfill'
import { HttpError, readVersion, readIdempotencyKey, respond, validate } from '../http.js'
import { addReminder, changeReminder, getReminder } from './reminders.js'
import { changeEvent, getEvent, listEvents, scheduleEvent } from './events.js'
import { calendar, listNotifications, listReminders, upcoming } from './queries.js'
import { changeNotification, markAllRead, savePreferences } from './notifications.js'
import { preferences } from './common.js'
import {
  boolQuery, bounds, cancelEvent, completeEvent, createEvent, createReminder, editEvent, editReminder,
  eventStates, kinds, objectId, pagination, preferencesSchema, reminderStates, rescheduleEvent,
} from './validation.js'

const range = data => !data.from || !data.to || (data.to >= data.from && data.to - data.from <= 93 * 86400000)
const rangeError = 'Choose an ordered date range of at most 93 days.'
const eventsQuery = z.strictObject({
  ...pagination, ...bounds, status: z.enum(eventStates).optional(), kind: z.enum(kinds).optional(),
}).refine(range, rangeError)
const agendaQuery = z.strictObject({ ...pagination, ...bounds }).refine(range, rangeError)
const calendarQuery = z.strictObject({ ...pagination, from: z.iso.date(), to: z.iso.date() }).refine(data => {
  const days = Temporal.PlainDate.from(data.from).until(data.to).days
  return days >= 0 && days < 93
}, rangeError)
const reminderQuery = z.strictObject({
  ...pagination, ...bounds, state: z.enum(reminderStates).optional(),
}).refine(range, rangeError)
const notificationQuery = z.strictObject({ ...pagination, unread: boolQuery.optional() })
const readState = z.strictObject({ read: z.boolean() })
const watermark = z.strictObject({ throughSequence: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER) })

export function schedulingRouter({ originGuard, requireSession, requireCsrf }) {
  const router = Router()
  for (const path of ['/applications/:applicationId/interviews', '/interviews', '/reminders', '/activities/upcoming', '/activities/calendar', '/notifications', '/users/me/settings/notifications']) {
    router.use(path, originGuard, requireSession, (req, res, next) => {
      if (['GET', 'HEAD'].includes(req.method)) return next()
      requireCsrf(req, res, next)
    })
  }
  function identifier(req, res, next, value) {
    if (!objectId.safeParse(value).success) throw new HttpError(400, 'INVALID_ID', 'Invalid item ID.')
    next()
  }
  router.param('id', identifier)
  router.param('applicationId', identifier)
  const owner = req => req.auth.user.id
  const list = (res, result) => respond(res, result.data, 200, result.meta)
  const created = (res, result) => respond(res, result.value, result.replayed ? 200 : 201, { replayed: result.replayed })

  router.get('/applications/:applicationId/interviews', async (req, res) => list(res,
    await listEvents(owner(req), validate(eventsQuery, req.query), req.params.applicationId)))
  router.post('/applications/:applicationId/interviews', async (req, res) => created(res,
    await scheduleEvent(owner(req), req.params.applicationId.toLowerCase(), validate(createEvent, req.body), readIdempotencyKey(req))))
  router.get('/interviews', async (req, res) => list(res, await listEvents(owner(req), validate(eventsQuery, req.query))))
  router.get('/interviews/:id', async (req, res) => respond(res, await getEvent(owner(req), req.params.id)))
  router.patch('/interviews/:id', async (req, res) => respond(res,
    await changeEvent(owner(req), req.params.id, readVersion(req), 'edit', validate(editEvent, req.body))))
  for (const [action, schema] of Object.entries({ reschedule: rescheduleEvent, cancel: cancelEvent, complete: completeEvent })) {
    router.post('/interviews/:id/' + action, async (req, res) => respond(res,
      await changeEvent(owner(req), req.params.id, readVersion(req), action, validate(schema, req.body ?? {}))))
  }

  router.get('/reminders', async (req, res) => list(res, await listReminders(owner(req), validate(reminderQuery, req.query))))
  router.post('/reminders', async (req, res) => created(res,
    await addReminder(owner(req), validate(createReminder, req.body), readIdempotencyKey(req))))
  router.get('/reminders/:id', async (req, res) => respond(res, await getReminder(owner(req), req.params.id)))
  router.patch('/reminders/:id', async (req, res) => respond(res,
    await changeReminder(owner(req), req.params.id, readVersion(req), validate(editReminder, req.body))))
  router.post('/reminders/:id/cancel', async (req, res) => {
    validate(z.strictObject({}), req.body ?? {})
    respond(res, await changeReminder(owner(req), req.params.id, readVersion(req), {}, true))
  })

  router.get('/activities/upcoming', async (req, res) => list(res, await upcoming(owner(req), validate(agendaQuery, req.query))))
  router.get('/activities/calendar', async (req, res) => list(res,
    await calendar(owner(req), validate(calendarQuery, req.query), req.auth.user.settings.timeZone || 'UTC')))
  router.get('/notifications', async (req, res) => list(res, await listNotifications(owner(req), validate(notificationQuery, req.query))))
  router.patch('/notifications/:id/read', async (req, res) => respond(res, await changeNotification(
    owner(req), req.params.id, readVersion(req), validate(readState, req.body).read,
  )))
  router.post('/notifications/read-all', async (req, res) => respond(res, await markAllRead(
    owner(req), validate(watermark, req.body).throughSequence,
  )))
  router.delete('/notifications/:id', async (req, res) => {
    await changeNotification(owner(req), req.params.id, readVersion(req))
    res.status(204).end()
  })
  router.get('/users/me/settings/notifications', (req, res) => respond(res, preferences(req.auth.user)))
  router.patch('/users/me/settings/notifications', async (req, res) => respond(res,
    await savePreferences(owner(req), readVersion(req), validate(preferencesSchema, req.body))))
  return router
}
