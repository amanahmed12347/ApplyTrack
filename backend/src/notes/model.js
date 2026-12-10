import mongoose from 'mongoose'

const id = mongoose.Schema.Types.ObjectId
const optional = type => ({ type, default: null })
const note = new mongoose.Schema({
  ownerId: { type: id, required: true, immutable: true },
  applicationId: { type: id, required: true, immutable: true },
  kind: { type: String, enum: ['general', 'interview_questions', 'email_reference', 'follow_up'], required: true },
  body: { type: String, default: '', maxlength: 10000 },
  label: optional(String), dueAt: optional(Date), timeZone: optional(String),
  followUpState: optional(String), completedAt: optional(Date), outcome: optional(String),
  deletedAt: optional(Date), reminderOffset: optional(Number),
  scheduleVersion: { type: Number, default: 1 }, version: { type: Number, default: 1 },
}, { timestamps: true, versionKey: false })
note.index({ ownerId: 1, applicationId: 1, deletedAt: 1, createdAt: -1, _id: -1 })
note.index({ ownerId: 1, kind: 1, followUpState: 1, deletedAt: 1, dueAt: 1 })

export const Note = mongoose.model('Note', note)
