import mongoose from 'mongoose'

const id = mongoose.Schema.Types.ObjectId
const reference = { type: id, required: true }
const optional = type => ({ type, default: null })
const options = { timestamps: true, versionKey: false }
const version = { type: Number, required: true, default: 1 }

const event = new mongoose.Schema({
  ownerId: reference, applicationId: reference,
  kind: { type: String, enum: ['interview', 'assessment'], required: true },
  label: { type: String, required: true }, round: optional(Number),
  startsAt: { type: Date, required: true }, endsAt: optional(Date),
  timeZone: { type: String, required: true },
  channel: optional(String), meetingUrl: optional(String), location: optional(String),
  instructions: optional(String), notes: optional(String), outcome: optional(String),
  completedAt: optional(Date),
  status: { type: String, enum: ['scheduled', 'completed', 'cancelled', 'no_show'], default: 'scheduled' },
  scheduleVersion: version, version, reminderOffsets: { type: [Number], default: [] },
  reminderTimes: { type: [Date], default: [] },
}, options)
event.index({ ownerId: 1, status: 1, startsAt: 1, _id: 1 })
event.index({ ownerId: 1, applicationId: 1, startsAt: 1, _id: 1 })

const reminder = new mongoose.Schema({
  ownerId: reference, applicationId: optional(id), sourceId: optional(id),
  sourceType: optional(String),
  kind: { type: String, enum: ['interview', 'assessment', 'custom', 'follow_up'], required: true },
  label: { type: String, required: true }, timeZone: { type: String, required: true },
  state: { type: String, enum: ['pending', 'processing', 'sent', 'cancelled', 'expired', 'failed'], default: 'pending' },
  dueAt: { type: Date, required: true }, nextAttemptAt: { type: Date, required: true },
  scheduleVersion: version, version, attempts: { type: Number, default: 0 },
  leaseOwner: optional(String), leaseUntil: optional(Date), deliveredAt: optional(Date), lastErrorCode: optional(String),
}, options)
reminder.index({ state: 1, nextAttemptAt: 1 })
reminder.index({ state: 1, leaseUntil: 1 })
reminder.index({ ownerId: 1, applicationId: 1, state: 1, dueAt: 1 })
reminder.index({ ownerId: 1, dueAt: 1, _id: 1 })
reminder.index({ ownerId: 1, sourceId: 1, scheduleVersion: 1, dueAt: 1 }, {
  unique: true, partialFilterExpression: { sourceId: { $type: 'objectId' } },
})

const notification = new mongoose.Schema({
  ownerId: reference, applicationId: optional(id), sourceId: optional(id), reminderId: reference,
  sourceType: optional(String),
  deliveryKey: { type: String, required: true, unique: true },
  sequence: { type: Number, required: true },
  kind: { type: String, required: true }, title: { type: String, required: true },
  scheduledFor: { type: Date, required: true }, timeZone: { type: String, required: true },
  late: { type: Boolean, required: true },
  readAt: optional(Date), obsoleteAt: optional(Date), version,
}, options)
notification.index({ ownerId: 1, sequence: -1 }, { unique: true })
notification.index({ ownerId: 1, readAt: 1, sequence: -1 })
notification.index({ ownerId: 1, applicationId: 1, sourceId: 1 })
notification.index({ ownerId: 1, reminderId: 1 })

export const Interview = mongoose.model('Interview', event)
export const Reminder = mongoose.model('Reminder', reminder)
export const Notification = mongoose.model('Notification', notification)
export const initScheduling = () => Promise.all([Interview.init(), Reminder.init(), Notification.init()])
