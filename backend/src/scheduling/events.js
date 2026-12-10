import mongoose from 'mongoose'
import { Application } from '../applications/models.js'
import { appendActivities } from '../applications/activities.js'
import { HttpError } from '../http.js'
import { Interview, Reminder } from './models.js'
import { conflict, dateWindow, idempotentCreate, lockParent, lockPreferences, preferences, same, stale, unavailable, viewFields } from './common.js'
import { facet, objectId, pageResult, visibleParents } from './queries.js'
import { invalidateSchedule } from './invalidation.js'
import { resolveTime } from './validation.js'

const detailFields = ['label', 'round', 'channel', 'meetingUrl', 'location', 'instructions', 'notes', 'outcome']
const snapshot = event => ({
  startsAt: event.startsAt.toISOString(), endsAt: event.endsAt?.toISOString() ?? null, timeZone: event.timeZone,
})
const intervalEnd = (start, end) => end ?? new Date(start.getTime() + 60 * 60 * 1000)

async function readEvent(ownerId, id, session = null) {
  const event = await Interview.findOne({ _id: id, ownerId }).session(session).lean()
  if (!event) throw unavailable()
  const parent = await Application.findOne({
    _id: event.applicationId, ownerId, deletedAt: null,
  }).select('company title _id archivedAt').session(session).lean()
  if (!parent) throw unavailable()
  return {
    event, application: { id: String(parent._id), company: parent.company, title: parent.title, archived: Boolean(parent.archivedAt) },
  }
}

export async function getEvent(ownerId, id, session) {
  const { event, application } = await readEvent(ownerId, id, session)
  return viewFields(event, { application })
}

export async function listEvents(ownerId, query, applicationId) {
  if (applicationId && !await Application.exists({ ownerId, _id: applicationId, deletedAt: null })) throw unavailable()
  const filter = {
    ownerId: objectId(ownerId), ...(applicationId && { applicationId: objectId(applicationId) }),
    ...(query.kind && { kind: query.kind }), ...(query.status && { status: query.status }),
    ...((query.from || query.to) && { startsAt: dateWindow(query) }),
  }
  const [result] = await Interview.aggregate([
    { $match: filter }, ...visibleParents({ active: !applicationId }), facet({ startsAt: 1, _id: 1 }, query),
  ]).option({ maxTimeMS: 5000 })
  return pageResult(result, query, row => viewFields(row))
}

async function scheduleData(ownerId, input, current, settings, session) {
  const startsAt = resolveTime(input, 'starts')
  const endsAt = resolveTime(input, 'ends', false)
  const timeZone = input.timeZone
  if (endsAt && endsAt <= startsAt) throw new HttpError(422, 'INVALID_END', 'End time must be after the start time.')
  const reminderOffsets = [...(input.reminderOffsets ?? current?.reminderOffsets ?? settings.eventOffsetsMinutes)].sort((a, b) => b - a)
  const reminderTimes = [...(input.reminderTimes ?? current?.reminderTimes ?? [])].sort((a, b) => a - b)
  if (reminderOffsets.length + reminderTimes.length > 5) throw new HttpError(422, 'INVALID_REMINDERS', 'Choose at most five reminder times.')
  if (reminderTimes.some(time => time >= startsAt)) throw new HttpError(422, 'INVALID_REMINDERS', 'Reminder times must be before the event.')
  const values = { startsAt, endsAt, timeZone, reminderOffsets, reminderTimes }
  const unchanged = current && Object.keys(values).every(key => same(current[key], values[key]))
  if (unchanged) return { values, unchanged, dueTimes: [] }

  const now = new Date()
  if (startsAt <= now && !input.confirmPast) throw conflict('CONFIRM_PAST', 'This activity starts in the past. Confirm to save it without reminders.')
  if (!input.confirmOverlap) {
    const match = await Interview.aggregate([
      { $match: { ownerId: new mongoose.Types.ObjectId(String(ownerId)), status: 'scheduled',
        startsAt: { $lt: intervalEnd(startsAt, endsAt) }, ...(current && { _id: { $ne: current._id } }) } },
      { $match: { $expr: { $gt: [{ $ifNull: ['$endsAt', { $add: ['$startsAt', 3600000] }] }, startsAt] } } },
      { $lookup: { from: Application.collection.name, localField: 'applicationId', foreignField: '_id', as: 'parent' } },
      { $match: { parent: { $elemMatch: { deletedAt: null, archivedAt: null } } } },
      { $limit: 1 }, { $project: { label: 1 } },
    ]).session(session)
    if (match.length) throw conflict('CONFIRM_OVERLAP', 'This overlaps another scheduled activity.', { label: match[0].label })
  }
  const requested = [...reminderOffsets.map(minutes => new Date(startsAt.getTime() - minutes * 60000)), ...reminderTimes]
  if (!settings.inApp || startsAt <= now) return { values, dueTimes: [] }
  const hasPast = requested.some(time => time <= now)
  if (hasPast && !input.overdueReminderChoice) {
    throw conflict('CHOOSE_OVERDUE_REMINDERS', 'One or more reminder times have passed. Skip them or send one reminder now.')
  }
  const future = requested.filter(time => time > now).map(Number)
  if (hasPast && input.overdueReminderChoice === 'send_now') future.push(Number(now))
  return { values, dueTimes: [...new Set(future)].map(time => new Date(time)) }
}

async function eventReminders(event, dueTimes, session) {
  if (!dueTimes.length) return []
  const rows = await Reminder.insertMany(dueTimes.map(dueAt => ({
    ownerId: event.ownerId, applicationId: event.applicationId, sourceId: event._id,
    kind: event.kind, label: event.label, timeZone: event.timeZone,
    dueAt, nextAttemptAt: dueAt, scheduleVersion: event.scheduleVersion,
  })), { session })
  return rows.map(row => ({ id: row.id, dueAt: row.dueAt }))
}

export async function scheduleEvent(ownerId, applicationId, data, key) {
  return idempotentCreate({
    ownerId, route: 'POST /applications/' + applicationId + '/interviews', key, data,
    load: async (id, session) => {
      const event = await getEvent(ownerId, id, session)
      const reminders = await Reminder.find({ ownerId, sourceId: id, scheduleVersion: event.scheduleVersion })
        .select('_id dueAt').session(session).limit(5).lean()
      return { ...event, reminders: reminders.map(item => ({ id: String(item._id), dueAt: item.dueAt })) }
    },
    create: async session => {
      const parent = await lockParent(ownerId, applicationId, session, { active: true, confirmed: data.confirmTerminalSchedule === true })
      const user = await lockPreferences(ownerId, session)
      const { values, dueTimes } = await scheduleData(ownerId, data, null, preferences(user), session)
      const fields = Object.fromEntries(detailFields.map(field => [field, data[field] ?? null]))
      const [event] = await Interview.create([{
        ...fields, ...values, ownerId, applicationId, kind: data.kind,
      }], { session })
      const reminders = await eventReminders(event, dueTimes, session)
      await appendActivities(parent, [{
        type: event.kind + '_scheduled', changes: { eventLabel: { before: null, after: event.label },
          schedule: { before: null, after: snapshot(event) } },
      }], session)
      return { resourceId: event._id, value: { ...viewFields(event.toObject()), reminders } }
    },
  })
}

export async function changeEvent(ownerId, id, version, action, data) {
  return mongoose.connection.transaction(async session => {
    const { event } = await readEvent(ownerId, id, session)
    if (event.version !== version) throw stale()
    const parent = await lockParent(ownerId, event.applicationId, session, {
      active: action === 'reschedule', confirmed: data.confirmTerminalSchedule === true,
    })
    const update = {}
    const events = []
    let dueTimes = []
    let invalidates = false
    if (action === 'edit') {
      const changes = {}
      for (const key of detailFields) {
        if (data[key] === undefined || same(data[key], event[key])) continue
        update[key] = data[key]
        const shorten = value => typeof value === 'string' ? value.slice(0, 200) : value
        changes[key] = { before: shorten(event[key]), after: shorten(data[key]) }
      }
      if (Object.keys(changes).some(key => key !== 'outcome')) events.push({ type: 'event_updated', changes })
      if (changes.outcome) events.push({ type: 'outcome_recorded', changes: { outcome: changes.outcome } })
    } else if (action === 'reschedule') {
      if (event.status !== 'scheduled') throw conflict('EVENT_NOT_SCHEDULED', 'Only scheduled activities can be rescheduled.')
      const user = await lockPreferences(ownerId, session)
      const schedule = await scheduleData(ownerId, data, event, preferences(user), session)
      if (!schedule.unchanged) {
        Object.assign(update, schedule.values)
        dueTimes = schedule.dueTimes
        invalidates = true
        events.push({
          type: same(snapshot(event), snapshot(schedule.values)) ? 'event_schedule_updated' : event.kind + '_rescheduled',
          reason: data.reason,
          changes: { schedule: { before: snapshot(event), after: snapshot(schedule.values) },
            reminderOffsets: { before: event.reminderOffsets, after: schedule.values.reminderOffsets },
            reminderTimes: { before: event.reminderTimes, after: schedule.values.reminderTimes } },
        })
      }
    } else {
      const status = action === 'cancel' ? 'cancelled' : data.status
      if (event.status === status) return viewFields(event)
      if (event.status !== 'scheduled') throw conflict('EVENT_NOT_SCHEDULED', 'This activity is no longer scheduled.')
      update.status = status
      if (status !== 'cancelled') {
        update.completedAt = data.completedAt ?? new Date()
        if (update.completedAt > new Date()) throw new HttpError(422, 'INVALID_COMPLETION_DATE', 'Completion cannot be in the future.')
        if (data.notes !== undefined) update.notes = data.notes
        if (data.outcome !== undefined) update.outcome = data.outcome
      }
      events.push({
        type: status === 'cancelled' ? 'event_cancelled' : status === 'no_show' ? 'event_no_show' : event.kind + '_completed',
        reason: data.reason, changes: { eventStatus: { before: event.status, after: status },
          ...(data.outcome !== undefined && { outcome: { before: event.outcome?.slice(0, 200) ?? null, after: data.outcome?.slice(0, 200) ?? null } }) },
      })
      invalidates = true
    }
    if (!Object.keys(update).length) return viewFields(event)
    const changed = await Interview.findOneAndUpdate({ ownerId, _id: id, version }, {
      $set: update, $inc: { version: 1, ...(invalidates && { scheduleVersion: 1 }) },
    }, { session, returnDocument: 'after' }).lean()
    if (!changed) throw stale()
    if (invalidates) await invalidateSchedule(ownerId, id, session)
    if (update.label && !invalidates) await Reminder.updateMany({ ownerId, sourceId: id, state: { $in: ['pending', 'processing'] } },
      { $set: { label: update.label } }, { session })
    const reminders = await eventReminders(changed, dueTimes, session)
    await appendActivities(parent, events.map(item => ({ ...item, changes: {
      eventLabel: { before: null, after: changed.label }, ...item.changes,
    } })), session)
    return { ...viewFields(changed), reminders }
  })
}
