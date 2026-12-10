import { createHash } from 'node:crypto'
import mongoose from 'mongoose'
import { Application, IdempotencyReceipt } from '../applications/models.js'
import { User } from '../auth/models.js'
import { HttpError } from '../http.js'

export const terminal = new Set(['offer', 'rejected', 'withdrawn'])
export const unavailable = () => new HttpError(404, 'NOT_FOUND', 'This item is unavailable.')
export const stale = () => new HttpError(409, 'STALE_VERSION', 'This item changed. Load the latest version before saving.')
export const conflict = (code, message, details) => new HttpError(409, code, message, undefined, details)
export const same = (a, b) => JSON.stringify(a) === JSON.stringify(b)

export async function lockParent(ownerId, id, session, { active = false, confirmed = true } = {}) {
  const parent = await Application.findOneAndUpdate({ ownerId, _id: id, deletedAt: null },
    { $inc: { scheduleRevision: 1 } }, { session, timestamps: false, returnDocument: 'after' }).lean()
  if (!parent) throw unavailable()
  if (active && parent.archivedAt) throw conflict('ARCHIVED_APPLICATION', 'Restore this application before scheduling.')
  if (active && terminal.has(parent.status) && !confirmed) {
    throw conflict('CONFIRM_TERMINAL_SCHEDULE', 'Confirm you still want to schedule this for a closed application.')
  }
  return parent
}

export async function lockPreferences(ownerId, session, incrementSequence = false) {
  const increment = { scheduleRevision: 1 }
  if (incrementSequence) increment.notificationSequence = 1
  const user = await User.findOneAndUpdate({ _id: ownerId }, { $inc: increment },
    { session, timestamps: false, returnDocument: 'after' }).lean()
  if (!user) throw unavailable()
  return user
}

export const preferences = user => ({
  inApp: user.settings?.notifications?.inApp ?? true,
  eventOffsetsMinutes: user.settings?.notifications?.eventOffsetsMinutes ?? [1440, 60],
  timeZone: user.settings?.timeZone ?? 'UTC',
  version: user.settings?.notifications?.version ?? 1,
})

export async function idempotentCreate({ ownerId, route, key, data, load, create }) {
  const filter = { ownerId, route, key }
  const requestHash = createHash('sha256').update(JSON.stringify(data)).digest('hex')
  async function replay(receipt, session) {
    if (receipt.requestHash !== requestHash) throw conflict('IDEMPOTENCY_CONFLICT', 'This request key was already used with different information.')
    return { value: await load(receipt.resourceId, session), replayed: true }
  }
  try {
    return await mongoose.connection.transaction(async session => {
      const receipt = await IdempotencyReceipt.findOne(filter).session(session).lean()
      if (receipt) return replay(receipt, session)
      const { resourceId, value } = await create(session)
      await IdempotencyReceipt.create([{
        ...filter, requestHash, resourceId, expiresAt: new Date(Date.now() + 86400000),
      }], { session })
      return { value, replayed: false }
    })
  } catch (error) {
    if (error.code === 11000 && error.keyPattern?.key) {
      const receipt = await IdempotencyReceipt.findOne(filter).lean()
      if (receipt) return replay(receipt, null)
    }
    throw error
  }
}

export function viewFields(value, extra = {}) {
  const { _id, ownerId: _owner, ...publicFields } = value
  void _owner
  return { id: String(_id), ...publicFields, ...extra }
}

export const dateWindow = ({ from, to }) => ({
  ...(from && { $gte: from }), ...(to && { $lte: to }),
})
