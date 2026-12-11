import mongoose from 'mongoose'
import { statuses, employmentTypes, workModes, salaryPeriods } from '../../../shared/applications.js'

const id = mongoose.Schema.Types.ObjectId
const ownerId = { type: id, required: true, immutable: true }
const nullable = type => ({ type, default: null })
const salary = new mongoose.Schema({
  min: nullable(Number), max: nullable(Number), currency: { type: String, required: true },
  period: { type: String, enum: Object.keys(salaryPeriods), required: true },
}, { _id: false })
const contact = new mongoose.Schema({
  name: String, role: String, email: nullable(String), phone: nullable(String), notes: nullable(String),
}, { _id: false })
const submittedResume = new mongoose.Schema({
  name: String, versionLabel: String, uploadedAt: Date, sha256: String,
}, { _id: false })

const application = new mongoose.Schema({
  ownerId,
  company: { type: String, required: true, maxlength: 200 },
  title: { type: String, required: true, maxlength: 200 },
  location: { ...nullable(String), maxlength: 300 },
  status: { type: String, enum: Object.keys(statuses), default: 'saved', required: true },
  employmentType: { ...nullable(String), enum: Object.keys(employmentTypes) },
  workMode: { ...nullable(String), enum: Object.keys(workModes) },
  salary: nullable(salary),
  origin: { type: String, enum: ['web', 'extension'], default: 'web' },
  externalPostingId: { ...nullable(String), maxlength: 200 },
  source: { ...nullable(String), maxlength: 100 },
  postingUrl: { ...nullable(String), maxlength: 2048 },
  description: { ...nullable(String), maxlength: 50000 },
  appliedOn: nullable(String),
  hasAppliedOn: { type: Boolean, required: true, default: false },
  submittedAt: nullable(Date),
  responseRecorded: { type: Boolean, default: false },
  firstResponseOn: nullable(String),
  interviewReachedOverride: nullable(Boolean),
  resumeId: nullable(id),
  submittedResume: nullable(submittedResume),
  contacts: { type: [contact], default: [] },
  normalizedCompany: { type: String, required: true },
  normalizedTitle: { type: String, required: true },
  normalizedLocation: nullable(String),
  identityKeys: { type: [String], default: [] },
  postingKeys: { type: [String], default: [] },
  postingInstanceId: nullable(String),
  archivedAt: nullable(Date),
  deletedAt: nullable(Date),
  scheduleRevision: { type: Number, default: 0 },
  version: { type: Number, required: true, default: 1 },
}, { timestamps: true, versionKey: false })

application.index({ ownerId: 1, deletedAt: 1, archivedAt: 1, createdAt: -1, _id: -1 })
application.index({ ownerId: 1, deletedAt: 1, archivedAt: 1, status: 1 })
application.index({ ownerId: 1, normalizedCompany: 1, normalizedTitle: 1 })
application.index({ ownerId: 1, resumeId: 1, deletedAt: 1 })
application.index({ ownerId: 1, postingKeys: 1 }, {
  partialFilterExpression: { 'postingKeys.0': { $exists: true }, deletedAt: null },
})
application.index({ ownerId: 1, identityKeys: 1 }, {
  name: 'unique_posting_identity',
  unique: true,
  partialFilterExpression: { 'identityKeys.0': { $exists: true }, deletedAt: null },
})

const activity = new mongoose.Schema({
  ownerId,
  applicationId: { type: id, required: true, immutable: true },
  type: { type: String, required: true, immutable: true },
  occurredAt: { type: Date, required: true, immutable: true },
  recordedAt: { type: Date, required: true, immutable: true },
  effectiveOn: { ...nullable(String), immutable: true },
  reason: { ...nullable(String), maxlength: 1000, immutable: true },
  changes: { type: mongoose.Schema.Types.Mixed, default: {}, immutable: true },
}, { versionKey: false, minimize: false })
activity.index({ ownerId: 1, applicationId: 1, occurredAt: -1, _id: -1 })
activity.index({ ownerId: 1, recordedAt: -1, _id: -1 })

const receipt = new mongoose.Schema({
  ownerId, route: { type: String, required: true }, key: { type: String, required: true },
  requestHash: { type: String, required: true }, applicationId: id, resourceId: id,
  expiresAt: { type: Date, required: true, expires: 0 },
}, { versionKey: false })
receipt.index({ ownerId: 1, route: 1, key: 1 }, { unique: true, name: 'unique_create_receipt' })

const deletion = new mongoose.Schema({
  ownerId, applicationId: { type: id, required: true, unique: true },
  nextAttemptAt: { type: Date, required: true, index: true },
  attempts: { type: Number, default: 0 },
}, { timestamps: true, versionKey: false })

export const Application = mongoose.model('Application', application)
export const ApplicationActivity = mongoose.model('ApplicationActivity', activity)
export const IdempotencyReceipt = mongoose.model('IdempotencyReceipt', receipt)
export const DeletionTask = mongoose.model('DeletionTask', deletion)

export function initApplications() {
  return Promise.all([Application.init(), ApplicationActivity.init(), IdempotencyReceipt.init(), DeletionTask.init()])
}
