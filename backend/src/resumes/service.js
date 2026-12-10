import { randomBytes } from 'node:crypto'
import mongoose from 'mongoose'
import { Application } from '../applications/models.js'
import { conflict, lockPreferences, stale, unavailable } from '../scheduling/common.js'
import { HttpError } from '../http.js'
import { Resume } from './model.js'
import { hashFile } from './storage.js'

export const resumeView = row => ({
  id: String(row._id), name: row.name, versionLabel: row.versionLabel, originalFilename: row.originalFilename,
  sizeBytes: row.sizeBytes, state: row.state, archivedAt: row.archivedAt, createdAt: row.createdAt,
  version: row.version, scanStatus: row.scanResultCode, applicationCount: row.applicationCount ?? 0,
})

export async function getResume(ownerId, id) {
  const row = await Resume.findOne({ ownerId, _id: id, state: { $ne: 'deleting' } }).lean()
  if (!row) throw unavailable()
  return row
}

async function enforceQuota(ownerId, session) {
  const count = await Resume.countDocuments({ ownerId, archivedAt: null, state: { $ne: 'deleting' } }).session(session)
  if (count >= 20) throw conflict('RESUME_QUOTA', 'Archive or delete an active resume before adding another version.')
}

export async function storeResume(ownerId, selection, storage) {
  const { name, versionLabel, filename, bytes } = selection
  const row = await mongoose.connection.transaction(async session => {
    await lockPreferences(ownerId, session)
    await enforceQuota(ownerId, session)
    const [created] = await Resume.create([{
      ownerId, name, versionLabel, originalFilename: filename, storageKey: randomBytes(24).toString('hex') + '.pdf',
      sizeBytes: bytes.length, sha256: hashFile(bytes), state: 'uploading',
      nextAttemptAt: new Date(Date.now() + 120000),
    }], { session })
    return created
  })
  try {
    await storage.write(row.storageKey, bytes)
  } catch {
    await Resume.updateOne({ _id: row._id, ownerId, state: 'uploading' }, {
      $set: { state: 'failed', scanResultCode: 'UPLOAD_INCOMPLETE' }, $inc: { version: 1 },
    })
    throw new HttpError(503, 'STORAGE_UNAVAILABLE', 'Could not store the upload. Try again.')
  }
  const saved = await Resume.findOneAndUpdate({ _id: row._id, ownerId, state: 'uploading' }, {
    $set: { state: 'quarantined', nextAttemptAt: new Date() }, $inc: { version: 1 },
  }, { returnDocument: 'after' }).lean()
  if (!saved) throw conflict('UPLOAD_INTERRUPTED', 'This upload is no longer available.')
  return resumeView(saved)
}

export async function listResumes(ownerId, { page, limit, archived, eligible }) {
  const owner = new mongoose.Types.ObjectId(ownerId)
  const filter = { ownerId: owner, archivedAt: archived ? { $ne: null } : null,
    state: eligible ? 'ready' : { $ne: 'deleting' } }
  const [result] = await Resume.aggregate([
    { $match: filter },
    { $facet: {
      list: [
        { $sort: { createdAt: -1, _id: -1 } }, { $skip: (page - 1) * limit }, { $limit: limit },
        { $lookup: { from: Application.collection.name, localField: '_id', foreignField: 'resumeId',
          pipeline: [{ $match: { ownerId: owner, deletedAt: null } }, { $count: 'total' }], as: 'usage' } },
        { $set: { applicationCount: { $ifNull: [{ $arrayElemAt: ['$usage.total', 0] }, 0] } } },
      ],
      count: [{ $count: 'total' }],
    } },
  ]).option({ maxTimeMS: 5000 })
  const total = result.count[0]?.total ?? 0
  return { data: result.list.map(resumeView), meta: { page, limit, total, totalPages: Math.ceil(total / limit) } }
}

export async function changeResume(ownerId, id, version, data, deleting = false) {
  return mongoose.connection.transaction(async session => {
    // All archive/restore operations share the account write lock with upload reservations.
    if (data.archived !== undefined) await lockPreferences(ownerId, session)
    const filter = { ownerId, _id: id, state: { $ne: 'deleting' } }
    const row = await Resume.findOneAndUpdate(filter, { $inc: { referenceRevision: 1 } },
      { session, timestamps: false, returnDocument: 'after' }).lean()
    if (!row) throw unavailable()
    if (row.version !== version) throw stale()
    if (row.state === 'uploading') throw conflict('UPLOAD_IN_PROGRESS', 'Wait for this upload to finish.')
    if (deleting) {
      const usage = await Application.find({ ownerId, resumeId: id, deletedAt: null })
        .select('_id company title').limit(20).session(session).lean()
      if (usage.length) throw conflict('RESUME_LINKED', 'Detach this resume from its applications before deleting it.', {
        applications: usage.map(job => ({ id: String(job._id), company: job.company, title: job.title })),
      })
      await Resume.updateOne(filter, {
        $set: { state: 'deleting', nextAttemptAt: new Date(), leaseToken: null }, $inc: { version: 1 },
      }, { session })
      return { id, status: 'pending' }
    }
    const change = {}
    if (data.name !== undefined && data.name !== row.name) change.name = data.name
    if (data.archived !== undefined && data.archived !== Boolean(row.archivedAt)) {
      if (!data.archived) await enforceQuota(ownerId, session)
      change.archivedAt = data.archived ? new Date() : null
    }
    if (!Object.keys(change).length) return resumeView(row)
    return resumeView(await Resume.findOneAndUpdate(filter, {
      $set: change, $inc: { version: 1 },
    }, { session, returnDocument: 'after' }).lean())
  })
}

export async function lockResumeForAssociation(ownerId, id, session) {
  const row = await Resume.findOneAndUpdate({ ownerId, _id: id, state: { $ne: 'deleting' } },
    { $inc: { referenceRevision: 1 } }, { session, timestamps: false, returnDocument: 'after' }).lean()
  if (!row) throw unavailable()
  if (row.state !== 'ready' || row.archivedAt) throw conflict('RESUME_UNAVAILABLE', 'Choose a ready resume from your active library.')
  return { name: row.name, versionLabel: row.versionLabel, sha256: row.sha256, uploadedAt: row.createdAt }
}

export async function downloadResume(ownerId, id, storage) {
  const row = await getResume(ownerId, id)
  if (row.state !== 'ready') throw conflict('RESUME_NOT_READY', 'This resume is not available for download.')
  let bytes
  try {
    bytes = await storage.read(row.storageKey)
    if (bytes.length !== row.sizeBytes || hashFile(bytes) !== row.sha256) throw Object.assign(new Error(), { code: 'FILE_MISMATCH' })
  } catch (error) {
    if (['ENOENT', 'FILE_MISMATCH'].includes(error.code)) {
      await Resume.updateOne({ ownerId, _id: id, state: 'ready' }, {
        $set: { state: 'failed', scanResultCode: 'FILE_UNAVAILABLE' }, $inc: { version: 1 },
      })
      throw unavailable()
    }
    throw new HttpError(503, 'STORAGE_UNAVAILABLE', 'Resume storage is temporarily unavailable.')
  }
  if (!await Resume.exists({ _id: id, ownerId, state: 'ready' })) throw unavailable()
  return { bytes, filename: row.originalFilename }
}
