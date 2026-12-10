import mongoose from 'mongoose'
import { Temporal } from '@js-temporal/polyfill'
import { Application } from '../applications/models.js'
import { User } from '../auth/models.js'
import { Interview, Reminder, Notification } from './models.js'
import { dateWindow, unavailable } from './common.js'
import { reminderView } from './reminders.js'
import { Note } from '../notes/model.js'

export const objectId = value => new mongoose.Types.ObjectId(String(value))

export function visibleParents({ active = false } = {}) {
  return [
    { $lookup: {
      from: Application.collection.name, localField: 'applicationId', foreignField: '_id',
      let: { owner: '$ownerId' }, pipeline: [
        { $match: { deletedAt: null, ...(active && { archivedAt: null }), $expr: { $eq: ['$ownerId', '$$owner'] } } },
        { $project: { _id: 0, id: { $toString: '$_id' }, company: 1, title: 1, archived: { $ne: ['$archivedAt', null] } } },
      ], as: 'application',
    } },
    { $unwind: { path: '$application', preserveNullAndEmptyArrays: true } },
    { $match: { $or: [{ applicationId: null }, { application: { $exists: true } }] } },
  ]
}

export function facet(sort, { page, limit }) {
  return { $facet: {
    items: [{ $sort: sort }, { $skip: (page - 1) * limit }, { $limit: limit }],
    count: [{ $count: 'total' }],
  } }
}

export function pageResult(result, { page, limit }, map) {
  const total = result?.count[0]?.total ?? 0
  return { data: (result?.items ?? []).map(map), meta: { page, limit, total, totalPages: Math.ceil(total / limit) } }
}

export async function listReminders(ownerId, query) {
  const [result] = await Reminder.aggregate([
    { $match: { ownerId: objectId(ownerId), ...(query.state && { state: query.state }),
      ...((query.from || query.to) && { dueAt: dateWindow(query) }) } },
    ...visibleParents(), facet({ dueAt: 1, _id: 1 }, query),
  ]).option({ maxTimeMS: 5000 })
  return pageResult(result, query, row => ({ ...reminderView(row), application: row.application ?? null }))
}

function schedulePipeline(ownerId, range, { applicationIds, reminders = 'standalone' } = {}) {
  const owner = { ownerId: objectId(ownerId), ...(applicationIds && { applicationId: { $in: applicationIds } }) }
  return [
    { $match: { ...owner, status: 'scheduled', startsAt: range } },
    { $project: { ownerId: 1, applicationId: 1, kind: 1, label: 1, at: '$startsAt', status: 1, timeZone: 1,
      type: { $literal: 'event' } } },
    ...(reminders ? [{ $unionWith: { coll: Reminder.collection.name, pipeline: [
      { $match: { ...owner, ...(reminders === 'standalone' && { sourceId: null }),
        state: { $in: reminders === 'all' ? ['pending', 'processing'] : ['pending', 'processing', 'failed'] }, dueAt: range } },
      { $project: { ownerId: 1, applicationId: 1, sourceId: 1, sourceType: 1, kind: 1, label: 1, at: '$dueAt',
        status: '$state', timeZone: 1, type: { $literal: 'reminder' } } },
    ] } }] : []),
    { $unionWith: { coll: Note.collection.name, pipeline: [
      { $match: { ...owner, kind: 'follow_up', followUpState: 'pending', deletedAt: null, dueAt: range } },
      { $project: { ownerId: 1, applicationId: 1, kind: 1, label: 1, at: '$dueAt',
        status: '$followUpState', timeZone: 1, followUpTask: { $literal: true }, type: { $literal: 'follow_up' } } },
    ] } },
  ]
}

const scheduleView = row => ({
  id: String(row._id), kind: row.kind, type: row.type, label: row.label, at: row.at, status: row.status,
  timeZone: row.timeZone, application: row.application ?? null, followUpTask: Boolean(row.followUpTask),
  ...(row.sourceId && { sourceId: String(row.sourceId), sourceType: row.sourceType ?? null }),
})

export async function nextActivitiesFor(ownerId, applicationIds) {
  const result = await Interview.aggregate([
    ...schedulePipeline(ownerId, { $gte: new Date() }, { applicationIds, reminders: null }),
    { $sort: { at: 1, _id: 1 } },
    { $group: { _id: '$applicationId', next: { $first: '$$ROOT' } } },
  ]).option({ maxTimeMS: 5000 })
  return new Map(result.map(row => [String(row._id), scheduleView(row.next)]))
}

export async function calendar(ownerId, query, timeZone) {
  const from = Temporal.PlainDate.from(query.from)
  const to = Temporal.PlainDate.from(query.to)
  const start = date => new Date(date.toZonedDateTime(timeZone).epochMilliseconds)
  const [result] = await Interview.aggregate([
    ...schedulePipeline(ownerId, { $gte: start(from), $lt: start(to.add({ days: 1 })) }, { reminders: 'all' }),
    ...visibleParents({ active: true }),
    { $facet: {
      ...facet({ at: 1, _id: 1 }, query).$facet,
      days: [{ $group: { _id: { date: { $dateToString: { date: '$at', format: '%Y-%m-%d', timezone: timeZone } },
        type: { $cond: [{ $eq: ['$type', 'event'] }, '$kind', '$type'] } },
        count: { $sum: 1 } } }],
    } },
  ]).option({ maxTimeMS: 5000 })
  const { data, meta } = pageResult(result, query, scheduleView)
  return { data, meta: { ...meta, timeZone, days: result.days.map(row => ({ ...row._id, count: row.count })) } }
}

export async function upcoming(ownerId, query) {
  const now = new Date()
  const latest = query.to ?? new Date(now.getTime() + 90 * 86400000)
  const range = dateWindow({ ...query, to: latest })
  const [result] = await Interview.aggregate([
    ...schedulePipeline(ownerId, range),
    ...visibleParents({ active: true }),
    { $set: { overdue: { $lt: ['$at', now] }, orderAt: {
      $cond: [{ $lt: ['$at', now] }, { $subtract: [now, '$at'] }, { $subtract: ['$at', now] }],
    } } },
    facet({ overdue: 1, orderAt: 1, _id: 1 }, query),
  ]).option({ maxTimeMS: 5000 })
  return pageResult(result, query, scheduleView)
}

export async function listNotifications(ownerId, query) {
  const owner = objectId(ownerId)
  // Capture the owner-local delivery sequence before reading the inbox.
  const current = await User.findById(owner).select('notificationSequence').lean()
  const throughSequence = current?.notificationSequence ?? 0
  const [result] = await Notification.aggregate([
    { $match: { ownerId: owner, sequence: { $lte: throughSequence } } },
    ...visibleParents(),
    { $facet: {
      ...facet({ sequence: -1 }, query).$facet,
      ...(query.unread && {
        items: [{ $match: { readAt: null } }, ...facet({ sequence: -1 }, query).$facet.items],
        count: [{ $match: { readAt: null } }, { $count: 'total' }],
      }),
      unread: [{ $match: { readAt: null } }, { $count: 'total' }],
    } },
  ]).option({ maxTimeMS: 5000 })
  const { data, meta } = pageResult(result, query, row => ({
    id: String(row._id), eventId: row.sourceType === 'note' ? null : row.sourceId,
    followUpId: row.sourceType === 'note' ? row.sourceId : null, application: row.application ?? null,
    kind: row.kind, title: row.title, scheduledFor: row.scheduledFor, createdAt: row.createdAt,
    readAt: row.readAt, obsoleteAt: row.obsoleteAt, late: row.late, version: row.version, timeZone: row.timeZone,
  }))
  return { data, meta: { ...meta, unreadCount: result?.unread[0]?.total ?? 0, throughSequence } }
}

export async function getNotification(ownerId, id, session) {
  const item = await Notification.findOne({ _id: id, ownerId }).session(session).lean()
  if (!item || (item.applicationId && !await Application.exists({
    _id: item.applicationId, ownerId, deletedAt: null,
  }).session(session))) throw unavailable()
  return item
}
