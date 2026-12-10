import mongoose from 'mongoose'

const userSchema = new mongoose.Schema({
  displayName: { type: String, required: true },
  email: { type: String, required: true, unique: true },
  passwordHash: { type: String, required: true, select: false },
  authVersion: { type: Number, required: true, default: 0 },
  settings: {
    timeZone: { type: String, default: 'UTC' },
    theme: { type: String, default: 'system' },
  },
}, { timestamps: true })

const sessionSchema = new mongoose.Schema({
  ownerId: { type: mongoose.Schema.Types.ObjectId, required: true },
  tokenHash: { type: String, required: true, unique: true },
  authVersion: { type: Number, required: true },
  expiresAt: { type: Date, required: true, expires: 0 },
  revokedAt: { type: Date, default: null },
  userAgent: { type: String, required: true },
}, { timestamps: true })

sessionSchema.index({ ownerId: 1, revokedAt: 1, createdAt: -1, _id: -1 })

export const User = mongoose.model('User', userSchema)
export const Session = mongoose.model('Session', sessionSchema)
