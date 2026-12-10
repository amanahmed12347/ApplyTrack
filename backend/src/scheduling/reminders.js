import mongoose from 'mongoose'
import { Application } from '../applications/models.js'
import { Notification, Reminder } from './models.js'
import { conflict, idempotentCreate, lockParent, lockPreferences, preferences, stale, unavailable, viewFields } from './common.js'
import { resolveTime } from './validation.js'

export const reminderView = reminder => viewFields({
  _id: reminder._id, applicationId: reminder.applicationId, sourceId: reminder.sourceId, sourceType: reminder.sourceType,
  kind: reminder.kind, label: reminder.label, dueAt: reminder.dueAt, timeZone: reminder.timeZone,
  state: reminder.state, version: reminder.version, scheduleVersion: reminder.scheduleVersion,
})

async function loadReminder(ownerId, id, session) {
  const reminder = await Reminder.findOne({ ownerId, _id: id }).session(session).lean()
  if (!reminder || (reminder.applicationId && !await Application.exists({
    _id: reminder.applicationId, ownerId, deletedAt: null,
  }).session(session))) throw unavailable()
  return reminder
}

export async function getReminder(ownerId, id) {
  return reminderView(await loadReminder(ownerId, id, null))
}

function validateDue(data, now) {
  const dueAt = resolveTime(data, 'due')
  if (dueAt > now) return dueAt
  if (data.overdueReminderChoice === 'send_now') return now
  throw conflict('CHOOSE_OVERDUE_REMINDERS', 'This reminder time has passed. Choose a future time or send it now.')
}

export async function addReminder(ownerId, data, key) {
  return idempotentCreate({
    ownerId, route: 'POST /reminders', key, data,
    load: async (id, session) => reminderView(await loadReminder(ownerId, id, session)),
    create: async session => {
      if (data.applicationId) await lockParent(ownerId, data.applicationId, session, {
        active: true, confirmed: data.confirmTerminalSchedule === true,
      })
      const user = await lockPreferences(ownerId, session)
      if (!preferences(user).inApp) throw conflict('NOTIFICATIONS_DISABLED', 'Enable in-app notifications before creating a reminder.')
      const dueAt = validateDue(data, new Date())
      const [row] = await Reminder.create([{
        ownerId, applicationId: data.applicationId, kind: data.kind, label: data.label,
        timeZone: data.timeZone, dueAt, nextAttemptAt: dueAt,
      }], { session })
      return { resourceId: row._id, value: reminderView(row) }
    },
  })
}

export async function changeReminder(ownerId, id, version, data, cancel = false) {
  return mongoose.connection.transaction(async session => {
    const row = await loadReminder(ownerId, id, session)
    if (row.version !== version) throw stale()
    if (row.sourceId) throw conflict('SOURCE_MANAGED_REMINDER', 'Change notifications on the activity schedule.')
    if (row.applicationId) await lockParent(ownerId, row.applicationId, session, {
      active: !cancel, confirmed: data.confirmTerminalSchedule === true,
    })
    if (cancel) {
      if (row.state === 'cancelled') return reminderView(row)
      if (!['pending', 'processing', 'failed'].includes(row.state)) {
        throw conflict('REMINDER_FINISHED', 'This reminder has already finished.')
      }
    } else {
      const user = await lockPreferences(ownerId, session)
      if (!preferences(user).inApp) throw conflict('NOTIFICATIONS_DISABLED', 'Enable in-app notifications before changing a reminder.')
    }

    const timing = data.dueAt || data.dueLocal
    const dueAt = timing ? validateDue({ timeZone: row.timeZone, ...data }, new Date()) : row.dueAt
    const scheduleChanged = Number(dueAt) !== Number(row.dueAt)
    const update = { ...(data.label && data.label !== row.label && { label: data.label }) }
    if (data.timeZone && data.timeZone !== row.timeZone) update.timeZone = data.timeZone
    if (scheduleChanged) Object.assign(update, { dueAt, nextAttemptAt: dueAt, timeZone: data.timeZone ?? row.timeZone,
      state: 'pending', attempts: 0, deliveredAt: null, lastErrorCode: null, leaseOwner: null, leaseUntil: null })
    if (cancel) Object.assign(update, { state: 'cancelled', leaseOwner: null, leaseUntil: null })
    if (!Object.keys(update).length) return reminderView(row)
    const changed = await Reminder.findOneAndUpdate({ ownerId, _id: id, version }, {
      $set: update, $inc: { version: 1, ...(scheduleChanged && { scheduleVersion: 1 }) },
    }, { session, returnDocument: 'after' }).lean()
    if (!changed) throw stale()
    if (scheduleChanged) await Notification.updateMany({ ownerId, reminderId: id, obsoleteAt: null }, {
      $set: { obsoleteAt: new Date() }, $inc: { version: 1 },
    }, { session })
    return reminderView(changed)
  })
}
