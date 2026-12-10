import mongoose from 'mongoose'
import { Application } from '../applications/models.js'
import { appendActivities } from '../applications/activities.js'
import { HttpError } from '../http.js'
import { conflict, dateWindow, idempotentCreate, lockParent, lockPreferences, preferences, same, stale, unavailable, viewFields } from '../scheduling/common.js'
import { invalidateSchedule } from '../scheduling/invalidation.js'
import { Reminder } from '../scheduling/models.js'
import { facet, objectId, pageResult, visibleParents } from '../scheduling/queries.js'
import { resolveTime } from '../scheduling/validation.js'
import { Note } from './model.js'

const filter = (ownerId, _id) => ({ ownerId, _id, deletedAt: null })
const snapshot = note => ({ dueAt: note.dueAt.toISOString(), timeZone: note.timeZone, reminderOffset: note.reminderOffset })
async function readNote(ownerId, id, session) {
  const note = await Note.findOne(filter(ownerId, id)).session(session).lean()
  if (!note || !await Application.exists({ _id: note.applicationId, ownerId, deletedAt: null }).session(session)) throw unavailable()
  return note
}
export async function getNote(ownerId, id, session = null) {
  return viewFields(await readNote(ownerId, id, session))
}

function timing(input, current) {
  const timeZone = input.timeZone ?? current?.timeZone
  const dueAt = input.dueAt || input.dueLocal ? resolveTime({ ...input, timeZone }, 'due') : current?.dueAt
  const reminderOffset = input.reminderOffset !== undefined ? input.reminderOffset : current?.reminderOffset ?? null
  return { dueAt, timeZone, reminderOffset }
}

async function addFollowUpReminder(note, input, session, settings) {
  if (note.reminderOffset == null || !settings.inApp) return []
  const now = new Date()
  let dueAt = new Date(note.dueAt.getTime() - note.reminderOffset * 60000)
  if (dueAt <= now) {
    if (input.overdueReminderChoice === 'skip') return []
    if (input.overdueReminderChoice !== 'send_now') {
      throw conflict('CHOOSE_OVERDUE_REMINDERS', 'The reminder time has passed. Skip it or send a reminder now.')
    }
    dueAt = now
  }
  const [row] = await Reminder.create([{
    ownerId: note.ownerId, applicationId: note.applicationId, sourceId: note._id, sourceType: 'note',
    kind: 'follow_up', label: note.label, timeZone: note.timeZone, dueAt, nextAttemptAt: dueAt,
    scheduleVersion: note.scheduleVersion,
  }], { session })
  return [{ id: row.id, dueAt }]
}

export async function addNote(ownerId, applicationId, data, key) {
  const followUp = data.kind === 'follow_up'
  async function create(session) {
    const parent = await lockParent(ownerId, applicationId, session, {
      active: followUp, confirmed: data.confirmTerminalSchedule === true,
    })
    const settings = followUp ? preferences(await lockPreferences(ownerId, session)) : null
    const [row] = await Note.create([{
      ownerId, applicationId, kind: data.kind, body: data.body,
      ...(followUp && { label: data.label, followUpState: 'pending', ...timing(data) }),
    }], { session })
    const reminders = followUp ? await addFollowUpReminder(row, data, session, settings) : []
    await appendActivities(parent, [followUp ? {
      type: 'follow_up_scheduled', changes: { eventLabel: { before: null, after: row.label },
        followUpSchedule: { before: null, after: snapshot(row) } },
    } : { type: 'note_added', changes: { noteKind: { before: null, after: row.kind } } }], session)
    return { resourceId: row._id, value: { ...viewFields(row.toObject()), reminders } }
  }
  return idempotentCreate({
    ownerId, route: 'POST /applications/' + applicationId + '/notes', key, data, create,
    load: (id, session) => getNote(ownerId, id, session),
  })
}

export async function changeNote(ownerId, id, version, data, action = 'edit') {
  return mongoose.connection.transaction(async session => {
    const note = await readNote(ownerId, id, session)
    if (note.version !== version) throw stale()
    const followUp = note.kind === 'follow_up'
    const wantsTiming = ['dueAt', 'dueLocal', 'timeZone', 'reminderOffset'].some(field => data[field] !== undefined)
    if (!followUp && (wantsTiming || data.label !== undefined || ['complete', 'cancel'].includes(action))) {
      throw new HttpError(422, 'INVALID_NOTE', 'This action is only available for follow-ups.')
    }
    if (followUp && data.kind !== undefined) throw new HttpError(422, 'INVALID_NOTE', 'A follow-up keeps its category.')
    const schedule = followUp && wantsTiming ? timing(data, note) : null
    const rescheduling = schedule && !same(schedule, { dueAt: note.dueAt, timeZone: note.timeZone, reminderOffset: note.reminderOffset })
    if (rescheduling && note.followUpState !== 'pending') throw conflict('FOLLOW_UP_FINISHED', 'Only pending follow-ups can be rescheduled.')
    const parent = await lockParent(ownerId, note.applicationId, session, {
      active: Boolean(rescheduling), confirmed: data.confirmTerminalSchedule === true,
    })
    const update = {}
    const events = []
    let invalidate = false
    if (action === 'delete') {
      update.deletedAt = new Date()
      events.push({ type: 'note_deleted', changes: { noteKind: { before: note.kind, after: null } } })
      invalidate = followUp
    } else if (action === 'edit') {
      if (data.body !== undefined && data.body !== note.body) {
        if (!followUp && !data.body) throw new HttpError(422, 'INVALID_NOTE', 'Enter note text.')
        update.body = data.body
      }
      if (data.label !== undefined && data.label !== note.label) update.label = data.label
      if (data.kind !== undefined && data.kind !== note.kind) update.kind = data.kind
      if (Object.keys(update).length) events.push({ type: followUp ? 'follow_up_updated' : 'note_updated', changes: {} })
      if (rescheduling) {
        Object.assign(update, schedule)
        invalidate = true
        events.push({ type: 'follow_up_rescheduled', changes: {
          followUpSchedule: { before: snapshot(note), after: snapshot(schedule) },
        } })
      }
    } else {
      const state = action === 'complete' ? 'completed' : 'cancelled'
      if (note.followUpState === state) return viewFields(note)
      if (note.followUpState !== 'pending') throw conflict('FOLLOW_UP_FINISHED', 'This follow-up is no longer pending.')
      update.followUpState = state
      if (state === 'completed') {
        update.completedAt = data.completedAt ?? new Date()
        if (update.completedAt > new Date()) throw new HttpError(422, 'INVALID_COMPLETION_DATE', 'Completion cannot be in the future.')
        update.outcome = data.outcome ?? null
      }
      invalidate = true
      events.push({ type: 'follow_up_' + state, reason: data.reason, changes: {
        followUpState: { before: note.followUpState, after: state },
      } })
    }
    if (!Object.keys(update).length) return viewFields(note)
    const row = await Note.findOneAndUpdate({ ...filter(ownerId, id), version }, {
      $set: update, $inc: { version: 1, ...(invalidate && { scheduleVersion: 1 }) },
    }, { session, returnDocument: 'after' }).lean()
    if (!row) throw stale()
    if (invalidate) await invalidateSchedule(ownerId, id, session)
    if (update.label && !invalidate) {
      await Reminder.updateMany({ ownerId, sourceId: id, state: { $in: ['pending', 'processing'] } },
        { $set: { label: update.label } }, { session })
    }
    const reminders = rescheduling ? await addFollowUpReminder(row, data, session, preferences(await lockPreferences(ownerId, session))) : []
    await appendActivities(parent, events.map(event => followUp ? { ...event, changes: {
      eventLabel: { before: null, after: row.label }, ...event.changes,
    } } : event), session)
    return { ...viewFields(row), reminders }
  })
}

export async function listNotes(ownerId, query, applicationId) {
  if (applicationId && !await Application.exists({ ownerId, _id: applicationId, deletedAt: null })) throw unavailable()
  const dates = dateWindow(query)
  if (query.overdue) dates.$lt = new Date()
  const [result] = await Note.aggregate([
    { $match: {
      ownerId: objectId(ownerId), deletedAt: null,
      ...(applicationId ? { applicationId: objectId(applicationId),
        ...(query.kind ? { kind: query.kind } : query.excludeFollowUps ? { kind: { $ne: 'follow_up' } } : {}) }
        : { kind: 'follow_up' }),
      ...((query.state || query.overdue) && { followUpState: query.overdue ? 'pending' : query.state }),
      ...(Object.keys(dates).length && { dueAt: dates }),
    } },
    ...visibleParents({ active: !applicationId && (query.state === 'pending' || query.overdue) }),
    facet(query.kind === 'follow_up' || !applicationId ? { dueAt: 1, _id: 1 } : { createdAt: -1, _id: -1 }, query),
  ]).option({ maxTimeMS: 5000 })
  return pageResult(result, query, row => viewFields(row))
}
