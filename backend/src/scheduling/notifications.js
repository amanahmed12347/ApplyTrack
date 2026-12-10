import mongoose from 'mongoose'
import { User } from '../auth/models.js'
import { Interview, Reminder, Notification } from './models.js'
import { lockParent, lockPreferences, preferences, same, stale } from './common.js'
import { cancelPending } from './invalidation.js'
import { getNotification } from './queries.js'
import { Note } from '../notes/model.js'

export async function changeNotification(ownerId, id, version, read) {
  return mongoose.connection.transaction(async session => {
    const item = await getNotification(ownerId, id, session)
    if (item.version !== version) throw stale()
    if (item.applicationId) await lockParent(ownerId, item.applicationId, session)
    if (read === undefined) {
      await Notification.deleteOne({ ownerId, _id: id, version }, { session })
      return
    }
    if (Boolean(item.readAt) === read) return { id, readAt: item.readAt, version }
    const next = await Notification.findOneAndUpdate({ ownerId, _id: id, version }, {
      $set: { readAt: read ? new Date() : null }, $inc: { version: 1 },
    }, { session, returnDocument: 'after' }).lean()
    return { id, readAt: next.readAt, version: next.version }
  })
}

export async function markAllRead(ownerId, throughSequence) {
  // The sequence is allocated at delivery commit under the owner's document lock.
  const limit = (await User.findById(ownerId).select('notificationSequence').lean())?.notificationSequence ?? 0
  const result = await Notification.updateMany({
    ownerId, readAt: null, sequence: { $lte: Math.min(throughSequence, limit) },
  }, { $set: { readAt: new Date() }, $inc: { version: 1 } })
  return { updatedCount: result.modifiedCount }
}

export async function savePreferences(ownerId, version, input) {
  return mongoose.connection.transaction(async session => {
    const user = await lockPreferences(ownerId, session)
    const current = preferences(user)
    if (current.version !== version) throw stale()
    const next = { ...input, eventOffsetsMinutes: [...input.eventOffsetsMinutes].sort((a, b) => b - a), version }
    if (same(current, next)) return current
    next.version++
    await User.updateOne({ _id: ownerId }, { $set: {
      'settings.timeZone': next.timeZone, 'settings.notifications': {
        inApp: next.inApp, eventOffsetsMinutes: next.eventOffsetsMinutes, version: next.version,
      },
    } }, { session })
    if (current.inApp && !next.inApp) await cancelPending({ ownerId }, session)
    return next
  })
}

export async function deleteChildrenBatch(ownerId, applicationId, session, batchSize) {
  for (const model of [Interview, Reminder, Notification, Note]) {
    const filter = { ownerId, applicationId }
    const ids = await model.find(filter).select('_id').limit(batchSize).session(session).lean()
    if (ids.length) await model.deleteMany({ ...filter, _id: { $in: ids.map(row => row._id) } }, { session })
    if (ids.length === batchSize) return false
  }
  return true
}
