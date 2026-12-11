import { createHash, randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import mongoose from 'mongoose'
import { HttpError } from '../http.js'
import { Application, ApplicationActivity, DeletionTask, IdempotencyReceipt } from './models.js'
import { appendActivities } from './activities.js'
import { identityKeys, normalize } from './identity.js'
import { fields } from './validation.js'
import { User } from '../auth/models.js'
import { confirmedConflict, confirmedMatch, hasSharedIdentity } from './duplicates.js'
import { nextActivitiesFor } from '../scheduling/queries.js'
import { cancelPending } from '../scheduling/invalidation.js'
import { terminal } from '../scheduling/common.js'
import { lockResumeForAssociation } from '../resumes/service.js'

const editable = Object.keys(fields)
const submittedStatuses = new Set(['applied', 'assessment', 'interview', 'offer', 'rejected'])
const route = 'POST /applications'
const sameKeyConflict = () => new HttpError(409, 'IDEMPOTENCY_CONFLICT', 'This request key was already used with different information.')

export const notFound = () => new HttpError(404, 'APPLICATION_NOT_FOUND', 'This application is unavailable.')
export const owned = (ownerId, _id) => ({ ownerId, _id, deletedAt: null })
const snapshotView = value => value ? {
  name: value.name, versionLabel: value.versionLabel, uploadedAt: value.uploadedAt,
} : null
export const publicApplication = (job, full = true) => ({
  id: String(job._id), company: job.company, title: job.title, location: job.location, status: job.status,
  appliedOn: job.appliedOn, employmentType: job.employmentType, workMode: job.workMode,
  archivedAt: job.archivedAt, createdAt: job.createdAt, version: job.version,
  ...(full && { origin: job.origin ?? 'web', externalPostingId: job.externalPostingId ?? null, salary: job.salary, source: job.source, postingUrl: job.postingUrl, description: job.description,
    submittedAt: job.submittedAt, updatedAt: job.updatedAt, contacts: job.contacts ?? [],
    resumeId: job.resumeId ?? null, submittedResume: snapshotView(job.submittedResume),
    responseRecorded: job.responseRecorded ?? false, firstResponseOn: job.firstResponseOn ?? null,
    interviewReachedOverride: job.interviewReachedOverride ?? null }),
})

export async function getApplication(ownerId, id, session = null) {
  const job = await Application.findOne(owned(ownerId, id)).session(session).lean()
  if (!job) throw notFound()
  return job
}

function normalized(job) {
  const keys = identityKeys(job.postingUrl)
  return {
    normalizedCompany: normalize(job.company), normalizedTitle: normalize(job.title),
    normalizedLocation: normalize(job.location),
    identityKeys: job.postingInstanceId ? keys.map(key => 'instance:' + job.postingInstanceId + ':' + key) : keys,
    postingKeys: job.postingInstanceId ? keys : [],
    hasAppliedOn: Boolean(job.appliedOn),
  }
}

async function duplicateError(error, ownerId, keys, excludeId) {
  if (error.code === 11000 && error.keyPattern?.identityKeys) {
    throw confirmedConflict(await confirmedMatch(ownerId, keys, { exclude: excludeId }))
  }
  throw error
}

async function lockPostingIdentity(ownerId, session) {
  await User.updateOne({ _id: ownerId }, { $inc: { postingRevision: 1 } }, { session, timestamps: false })
}

export async function createApplication(ownerId, data, key, repost, origin = 'web') {
  const payload = Object.fromEntries(editable.map(field => [field, data[field] ?? null]))
  if (origin === 'extension') {
    payload.origin = origin
    payload.externalPostingId = data.externalPostingId ?? null
  }
  payload.status = data.status
  payload.appliedOn = data.appliedOn ?? null
  if (data.resumeId) payload.resumeId = data.resumeId
  if (data.contacts?.length) payload.contacts = data.contacts
  const requestHash = createHash('sha256').update(JSON.stringify(repost ? { ...payload, reason: repost.reason } : payload)).digest('hex')
  const filter = { ownerId, route: repost ? route + '/' + repost.id + '/posting-instances' : route, key }
  const replay = async (receipt, session) => {
    if (receipt.requestHash !== requestHash) throw sameKeyConflict()
    return { job: await getApplication(ownerId, receipt.applicationId, session), replayed: true }
  }
  const keys = identityKeys(payload.postingUrl)
  const postingInstanceId = repost ? randomUUID() : null
  const derived = normalized({ ...payload, postingInstanceId })
  try {
    return await mongoose.connection.transaction(async session => {
      const receipt = await IdempotencyReceipt.findOne(filter).session(session).lean()
      if (receipt) return replay(receipt, session)
      if (keys.length) await lockPostingIdentity(ownerId, session)
      if (repost) {
        const previous = await getApplication(ownerId, repost.id, session)
        if (!hasSharedIdentity(previous, keys)) throw new HttpError(409, 'REPOST_IDENTITY_REQUIRED',
          'A repost must share a confirmed posting identity with the selected application.')
      } else {
        const match = await confirmedMatch(ownerId, keys, { session })
        if (match) throw confirmedConflict(match)
      }
      const submittedAt = payload.appliedOn || submittedStatuses.has(payload.status) ? new Date() : null
      const submittedResume = payload.resumeId ? await lockResumeForAssociation(ownerId, payload.resumeId, session) : null
      const [job] = await Application.create([{ ...payload, ...derived, ownerId, submittedAt, submittedResume, postingInstanceId }], { session })
      const events = [{ type: 'created', changes: { status: { before: null, after: job.status } } }]
      if (repost) events.push({ type: 'posting_instance_created', reason: repost.reason })
      if (submittedResume) events.push({ type: 'resume_associated', changes: {
        submittedResume: { before: null, after: snapshotView(submittedResume) },
      } })
      if (submittedAt) events.push({
        type: 'submitted', effectiveOn: job.appliedOn, changes: { appliedOn: { before: null, after: job.appliedOn } },
      })
      await appendActivities(job, events, session)
      await IdempotencyReceipt.create([{
        ...filter, requestHash, applicationId: job._id, expiresAt: new Date(Date.now() + 86400000),
      }], { session })
      return { job: job.toObject(), replayed: false }
    })
  } catch (error) {
    if (error.code === 11000) {
      const receipt = await IdempotencyReceipt.findOne(filter).lean()
      if (receipt) return replay(receipt, null)
    }
    return duplicateError(error, ownerId, keys)
  }
}

const stale = () => new HttpError(409, 'STALE_VERSION', 'This application changed. Reload the latest version before saving.')

async function changeApplication(ownerId, id, version, changes) {
  let keys = []
  try {
    return await mongoose.connection.transaction(async session => {
      const current = await getApplication(ownerId, id, session)
      if (current.version !== version) throw stale()
      const { update, events, cancelReminders } = await changes(current, session)
      if (!Object.keys(update).length) return current
      const derived = normalized({ ...current, ...update })
      keys = identityKeys(update.postingUrl !== undefined ? update.postingUrl : current.postingUrl)
      const previous = identityKeys(current.postingUrl)
      const changedKeys = keys.filter(key => !previous.includes(key))
      if (changedKeys.length) {
        await lockPostingIdentity(ownerId, session)
        const match = await confirmedMatch(ownerId, changedKeys, { exclude: id, session })
        if (match) throw confirmedConflict(match)
      }
      const job = await Application.findOneAndUpdate(
        { ...owned(ownerId, id), version },
        { $set: { ...update, ...derived }, $inc: { version: 1 } },
        { session, returnDocument: 'after', runValidators: true },
      ).lean()
      if (!job) throw stale()
      if (cancelReminders) await cancelPending({ ownerId, applicationId: id }, session)
      await appendActivities(job, events, session)
      return job
    })
  } catch (error) {
    return duplicateError(error, ownerId, keys, id)
  }
}

function submissionUpdate(current, patch, markSubmitted = false) {
  const nextDate = patch.appliedOn === undefined ? current.appliedOn : patch.appliedOn
  const nextSubmittedAt = patch.submitted === false && !nextDate
    ? null : current.submittedAt ?? (nextDate || markSubmitted || patch.submitted ? new Date() : null)
  if (nextDate === current.appliedOn && nextSubmittedAt === current.submittedAt) return null
  return {
    update: { appliedOn: nextDate, submittedAt: nextSubmittedAt },
    event: {
      type: !current.submittedAt && nextSubmittedAt ? 'submitted' : 'submission_corrected',
      effectiveOn: !current.submittedAt && nextSubmittedAt ? nextDate : null,
      changes: {
        appliedOn: { before: current.appliedOn, after: nextDate },
        submitted: { before: Boolean(current.submittedAt), after: Boolean(nextSubmittedAt) },
      },
    },
  }
}

export function editApplication(ownerId, id, version, data) {
  return changeApplication(ownerId, id, version, async (current, session) => {
    const update = {}
    const changed = {}
    for (const field of editable) {
      if (data[field] === undefined || isDeepStrictEqual(data[field], current[field])) continue
      update[field] = data[field]
      changed[field] = field === 'description'
        ? { before: current.description?.slice(0, 200) ?? null, after: data.description?.slice(0, 200) ?? null }
        : { before: current[field], after: data[field] }
    }
    const events = Object.keys(changed).length ? [{ type: 'details_updated', changes: changed }] : []
    if (data.contacts !== undefined && !isDeepStrictEqual(data.contacts, current.contacts ?? [])) {
      update.contacts = data.contacts
      events.push({ type: 'contacts_updated', changes: {} })
    }
    if (data.resumeId !== undefined && data.resumeId !== (current.resumeId ? String(current.resumeId) : null)) {
      update.resumeId = data.resumeId
      update.submittedResume = data.resumeId ? await lockResumeForAssociation(ownerId, data.resumeId, session) : null
      events.push({
        type: data.resumeId ? current.resumeId ? 'resume_changed' : 'resume_associated' : 'resume_detached',
        changes: { submittedResume: { before: snapshotView(current.submittedResume), after: snapshotView(update.submittedResume) } },
      })
    }
    if (data.submitted === false && data.appliedOn === undefined && current.appliedOn) {
      throw new HttpError(422, 'INVALID_INPUT', 'Clear the application date before correcting the submission marker.')
    }
    const submission = submissionUpdate(current, data)
    if (submission) {
      Object.assign(update, submission.update)
      events.push(submission.event)
    }
    const responseOn = data.firstResponseOn === undefined ? current.firstResponseOn ?? null : data.firstResponseOn
    const responseRecorded = data.responseRecorded ?? (data.firstResponseOn ? true : current.responseRecorded ?? false)
    const appliedOn = update.appliedOn === undefined ? current.appliedOn : update.appliedOn
    if (responseOn && (!responseRecorded || (appliedOn && responseOn < appliedOn))) {
      throw new HttpError(422, 'INVALID_RESPONSE_DATE', 'Clear the response date or enter a recorded response on or after the application date.')
    }
    const interview = data.interviewReachedOverride === undefined ? current.interviewReachedOverride ?? null : data.interviewReachedOverride
    if (responseOn !== (current.firstResponseOn ?? null) || responseRecorded !== (current.responseRecorded ?? false) ||
        interview !== (current.interviewReachedOverride ?? null)) {
      Object.assign(update, { firstResponseOn: responseOn, responseRecorded, interviewReachedOverride: interview })
      events.push({ type: 'hiring_facts_updated', changes: {
        firstResponseOn: { before: current.firstResponseOn ?? null, after: responseOn },
        responseRecorded: { before: current.responseRecorded ?? false, after: responseRecorded },
        interviewReachedOverride: { before: current.interviewReachedOverride ?? null, after: interview },
      } })
    }
    return { update, events }
  })
}

export function updateStatus(ownerId, id, version, data) {
  return changeApplication(ownerId, id, version, current => {
    const update = {}
    const events = []
    if (current.status !== data.status) {
      update.status = data.status
      events.push({
        type: 'status_changed', effectiveOn: data.effectiveOn, reason: data.reason,
        changes: { status: { before: current.status, after: data.status } },
      })
    }
    const submission = submissionUpdate(current, data, Boolean(update.status && submittedStatuses.has(update.status)))
    if (submission?.update.appliedOn && current.firstResponseOn && submission.update.appliedOn > current.firstResponseOn) {
      throw new HttpError(422, 'INVALID_RESPONSE_DATE', 'The application date cannot be after the recorded response. Correct the dates in Edit application.')
    }
    if (submission) {
      Object.assign(update, submission.update)
      events.push(submission.event)
    }
    return { update, events, cancelReminders: update.status && terminal.has(update.status) && data.terminalReminderChoice !== 'keep' }
  })
}

export function setArchived(ownerId, id, version, archived) {
  return changeApplication(ownerId, id, version, current => ({
    update: archived === Boolean(current.archivedAt) ? {} : { archivedAt: archived ? new Date() : null },
    events: [{ type: archived ? 'archived' : 'restored',
      changes: { archived: { before: Boolean(current.archivedAt), after: archived } } }],
    cancelReminders: archived,
  }))
}

export async function queueDeletion(ownerId, id, version) {
  return mongoose.connection.transaction(async session => {
    const app = await getApplication(ownerId, id, session)
    if (app.version !== version) throw stale()
    const now = new Date()
    await Application.updateOne(owned(ownerId, id), { $set: { deletedAt: now }, $inc: { version: 1 } }, { session })
    await cancelPending({ ownerId, applicationId: id }, session)
    const [task] = await DeletionTask.create([{ ownerId, applicationId: id, nextAttemptAt: now }], { session })
    return { id: task.id, status: 'pending' }
  })
}

const sortOptions = {
  newest: { createdAt: -1, _id: -1 }, oldest: { createdAt: 1, _id: 1 },
  applied_newest: { hasAppliedOn: -1, appliedOn: -1, _id: -1 },
  applied_oldest: { hasAppliedOn: -1, appliedOn: 1, _id: 1 },
  company_asc: { normalizedCompany: 1, _id: 1 }, company_desc: { normalizedCompany: -1, _id: -1 },
  title_asc: { normalizedTitle: 1, _id: 1 }, title_desc: { normalizedTitle: -1, _id: -1 },
}

async function paginated(Model, filter, sort, { page, limit }, select) {
  const [items, total] = await Promise.all([
    Model.find(filter).select(select).sort(sort).skip((page - 1) * limit).limit(limit).maxTimeMS(5000).lean(),
    Model.countDocuments(filter).maxTimeMS(5000),
  ])
  return { items, meta: { page, limit, total, totalPages: Math.ceil(total / limit) } }
}

export async function listApplications(ownerId, query) {
  const filter = { ownerId, deletedAt: null, archivedAt: query.archived === 'true' ? { $ne: null } : null }
  if (query.status) filter.status = { $in: query.status }
  if (query.employmentType) filter.employmentType = query.employmentType
  if (query.workMode) filter.workMode = query.workMode
  if (query.appliedFrom || query.appliedTo) {
    filter.hasAppliedOn = true
    filter.appliedOn = {
      ...(query.appliedFrom && { $gte: query.appliedFrom }), ...(query.appliedTo && { $lte: query.appliedTo }),
    }
  }
  if (query.search) {
    const literal = query.search.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    const match = { $regex: literal, $options: 'i' }
    filter.$or = [{ company: match }, { title: match }]
  }
  const { items, meta } = await paginated(Application, filter, sortOptions[query.sort], query,
    'company title location status appliedOn employmentType workMode archivedAt createdAt version')
  const next = query.includeNextActivity === 'true' && items.length ? await nextActivitiesFor(ownerId, items.map(item => item._id)) : null
  return { data: items.map(item => ({
    ...publicApplication(item, false), ...(next && { nextActivity: next.get(String(item._id)) ?? null }),
  })), meta }
}

export async function listActivities(ownerId, id, query) {
  const job = await getApplication(ownerId, id)
  const { items, meta } = await paginated(ApplicationActivity,
    { ownerId, applicationId: job._id }, { occurredAt: -1, _id: -1 }, query,
    'type occurredAt recordedAt effectiveOn reason changes')
  await getApplication(ownerId, id)
  return { data: items.map(({ _id, ...item }) => ({ id: String(_id), ...item })), meta }
}
