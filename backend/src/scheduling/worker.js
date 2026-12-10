import { randomUUID } from 'node:crypto'
import mongoose from 'mongoose'
import { Application } from '../applications/models.js'
import { User } from '../auth/models.js'
import { Interview, Notification, Reminder } from './models.js'
import { preferences } from './common.js'
import { Note } from '../notes/model.js'

const minute = 60000
const retryDelays = [30000, 2 * minute, 10 * minute, 30 * minute]
const leaseDuration = minute
const batchSize = 20

async function claim(now, ownerId) {
  return Reminder.findOneAndUpdate({
    ...(ownerId && { ownerId }),
    $or: [{ state: 'pending', nextAttemptAt: { $lte: now } }, { state: 'processing', leaseUntil: { $lte: now } }],
  }, { $set: {
    state: 'processing', leaseOwner: randomUUID(), leaseUntil: new Date(now.getTime() + leaseDuration),
  } }, { sort: { nextAttemptAt: 1, _id: 1 }, returnDocument: 'after' }).lean()
}

export async function deliverClaim(row, now = new Date()) {
  const filter = { _id: row._id, ownerId: row.ownerId, state: 'processing', leaseOwner: row.leaseOwner }
  return mongoose.connection.transaction(async session => {
    // Parent and account writes serialize delivery against deletion, archive and preference changes.
    let eligible = true
    if (row.applicationId) {
      const parent = await Application.findOneAndUpdate({
        _id: row.applicationId, ownerId: row.ownerId, deletedAt: null, archivedAt: null,
      }, { $inc: { scheduleRevision: 1 } }, { session, timestamps: false, returnDocument: 'after' }).lean()
      eligible = Boolean(parent)
    }
    const user = eligible ? await User.findOneAndUpdate({ _id: row.ownerId },
      { $inc: { scheduleRevision: 1 } }, { session, timestamps: false, returnDocument: 'after' }).lean() : null
    const current = await Reminder.findOneAndUpdate({ ...filter, leaseUntil: { $gt: now } },
      { $set: { leaseUntil: new Date(now.getTime() + leaseDuration) } },
      { session, returnDocument: 'after' }).lean()
    if (!current) return false
    let state = 'sent'
    if (!user || !preferences(user).inApp) state = 'cancelled'
    else if (current.sourceType === 'note') {
      const followUp = await Note.exists({
        _id: current.sourceId, ownerId: row.ownerId, applicationId: current.applicationId,
        kind: 'follow_up', followUpState: 'pending', deletedAt: null, scheduleVersion: current.scheduleVersion,
      }).session(session)
      if (!followUp) state = 'cancelled'
      else if (now - current.dueAt > 7 * 86400000) state = 'expired'
    } else if (current.sourceId) {
      const event = await Interview.findOne({
        _id: current.sourceId, ownerId: row.ownerId, applicationId: current.applicationId,
        status: 'scheduled', scheduleVersion: current.scheduleVersion,
      }).select('startsAt').session(session).lean()
      if (!event) state = 'cancelled'
      else if (event.startsAt <= now) state = 'expired'
    } else if (now - current.dueAt > 7 * 86400000) state = 'expired'

    if (state === 'sent') {
      const deliveryKey = String(current._id) + ':' + current.scheduleVersion + ':in_app'
      const existing = await Notification.exists({ deliveryKey }).session(session)
      if (!existing) {
        const owner = await User.findOneAndUpdate({ _id: row.ownerId }, { $inc: { notificationSequence: 1 } },
          { session, timestamps: false, returnDocument: 'after' }).select('notificationSequence').lean()
        await Notification.create([{
          ownerId: current.ownerId, applicationId: current.applicationId, sourceId: current.sourceId,
          sourceType: current.sourceType,
          reminderId: current._id, deliveryKey, sequence: owner.notificationSequence, kind: current.kind,
          title: current.label, scheduledFor: current.dueAt, timeZone: current.timeZone,
          late: now - current.dueAt > minute,
        }], { session })
      }
    }
    await Reminder.updateOne(filter, {
      $set: { state, deliveredAt: state === 'sent' ? now : null, leaseOwner: null, leaseUntil: null, lastErrorCode: null },
      $inc: { version: 1 },
    }, { session })
    return state === 'sent'
  })
}

export async function processReminderBatch({ clock = () => new Date(), jitter = Math.random, ownerId } = {}) {
  for (let i = 0; i < batchSize; i++) {
    const row = await claim(clock(), ownerId)
    if (!row) return
    try {
      await deliverClaim(row, clock())
    } catch (error) {
      const attempts = row.attempts + 1
      const terminal = attempts > retryDelays.length
      const now = clock()
      const delay = retryDelays[attempts - 1] ?? 0
      await Reminder.updateOne({
        _id: row._id, ownerId: row.ownerId, state: 'processing', leaseOwner: row.leaseOwner,
      }, { $set: {
        attempts, state: terminal ? 'failed' : 'pending', leaseOwner: null, leaseUntil: null,
        nextAttemptAt: new Date(now.getTime() + delay * (0.9 + jitter() * 0.2)),
        lastErrorCode: 'DELIVERY_FAILED',
      }, $inc: { version: 1 } })
      console.error({ task: 'reminder delivery', category: error.name })
    }
  }
}

export function startReminderWorker({ intervalMs = 15000 } = {}) {
  let pending
  let timer
  let stopped = false
  function poll() {
    pending = processReminderBatch().catch(error => console.error({ task: 'reminder poll', category: error.name }))
      .finally(() => {
        if (!stopped) timer = setTimeout(poll, intervalMs)
      })
  }
  poll()
  return async () => {
    stopped = true
    clearTimeout(timer)
    await pending
  }
}
