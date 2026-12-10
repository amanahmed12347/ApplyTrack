import { Notification, Reminder } from './models.js'

export async function cancelPending(filter, session) {
  await Reminder.updateMany({ ...filter, state: { $in: ['pending', 'processing'] } }, {
    $set: { state: 'cancelled', leaseOwner: null, leaseUntil: null }, $inc: { version: 1 },
  }, { session })
}

export async function invalidateSchedule(ownerId, sourceId, session) {
  await cancelPending({ ownerId, sourceId }, session)
  await Notification.updateMany({ ownerId, sourceId, obsoleteAt: null }, {
    $set: { obsoleteAt: new Date() }, $inc: { version: 1 },
  }, { session })
}
