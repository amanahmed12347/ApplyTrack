import mongoose from 'mongoose'

const resume = new mongoose.Schema({
  ownerId: { type: mongoose.Schema.Types.ObjectId, required: true, immutable: true },
  name: { type: String, required: true, maxlength: 100 },
  versionLabel: { type: String, required: true, immutable: true },
  originalFilename: { type: String, required: true, immutable: true },
  storageKey: { type: String, unique: true, required: true, immutable: true },
  sizeBytes: { type: Number, required: true, immutable: true },
  sha256: { type: String, required: true, immutable: true },
  mimeType: { type: String, default: 'application/pdf', immutable: true },
  state: { type: String, enum: ['uploading', 'quarantined', 'ready', 'failed', 'deleting'], required: true },
  scanResultCode: { type: String, default: null },
  archivedAt: { type: Date, default: null },
  nextAttemptAt: { type: Date, required: true },
  leaseToken: { type: String, default: null },
  referenceRevision: { type: Number, default: 0 },
  version: { type: Number, default: 1 },
}, { timestamps: true, versionKey: false })
resume.index({ ownerId: 1, archivedAt: 1, createdAt: -1, _id: -1 })
resume.index({ state: 1, nextAttemptAt: 1 })

export const Resume = mongoose.model('Resume', resume)
