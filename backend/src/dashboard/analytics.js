import { Temporal } from '@js-temporal/polyfill'
import { statuses } from '../../../shared/applications.js'
import { Application, ApplicationActivity } from '../applications/models.js'
import { Interview } from '../scheduling/models.js'
import { Note } from '../notes/model.js'
import { objectId, visibleParents } from '../scheduling/queries.js'

const yes = expression => ({ $cond: [expression, 1, 0] })
const exists = field => ({ $ne: [{ $ifNull: [field, null] }, null] })
const submitted = exists('$submittedAt')
const knownDate = exists('$appliedOn')
const sortRecent = { createdAt: -1, _id: -1 }

function scope(ownerId, includeArchived) {
  return { ownerId: objectId(ownerId), deletedAt: null, ...(!includeArchived && { archivedAt: null }) }
}
function applicationDates({ appliedFrom, appliedTo }) {
  return {
    ...(appliedFrom && { $gte: appliedFrom }), ...(appliedTo && { $lte: appliedTo }),
  }
}

function evidence(collection, as, criteria) {
  return { $lookup: {
    from: collection, localField: '_id', foreignField: 'applicationId', let: { owner: '$ownerId' },
    pipeline: [{ $match: { ...criteria, $expr: { $eq: ['$ownerId', '$$owner'] } } }, { $limit: 1 }, { $project: { _id: 1 } }],
    as,
  } }
}

export async function summary(ownerId, query) {
  const dated = Boolean(query.appliedFrom || query.appliedTo)
  const [result] = await Application.aggregate([
    { $match: scope(ownerId, query.includeArchived) },
    { $facet: {
      unknown: [{ $match: { submittedAt: { $ne: null }, appliedOn: null } }, { $count: 'total' }],
      values: [
        ...(dated ? [{ $match: { appliedOn: applicationDates(query) } }] : []),
        evidence(ApplicationActivity.collection.name, 'interviewHistory', {
          type: { $in: ['created', 'status_changed'] }, 'changes.status.after': 'interview',
        }),
        evidence(Interview.collection.name, 'interviewEvents', { kind: 'interview', status: { $in: ['scheduled', 'completed'] } }),
        { $group: {
          _id: '$status', count: { $sum: 1 }, submitted: { $sum: yes(submitted) },
          responses: { $sum: yes({ $and: [submitted, { $eq: ['$responseRecorded', true] }] }) },
          interviews: { $sum: yes({ $and: [submitted, { $ifNull: ['$interviewReachedOverride', { $or: [
            { $eq: ['$status', 'interview'] }, { $gt: [{ $size: '$interviewHistory' }, 0] },
            { $gt: [{ $size: '$interviewEvents' }, 0] },
          ] }] }] }) },
        } },
      ],
    } },
  ]).option({ maxTimeMS: 5000 })
  const buckets = Object.fromEntries(Object.keys(statuses).map(key => [key, 0]))
  let total = 0
  let submissions = 0
  let responses = 0
  let interviews = 0
  for (const row of result.values) {
    buckets[row._id] = row.count
    total += row.count
    submissions += row.submitted
    responses += row.responses
    interviews += row.interviews
  }
  const rate = numerator => ({ numerator, denominator: submissions, percent: submissions ? (numerator / submissions) * 100 : null })
  return {
    total, submitted: submissions, statuses: buckets,
    responseRate: rate(responses), interviewConversionRate: rate(interviews),
    unknownDateCount: result.unknown[0]?.total ?? 0,
    cohort: { appliedFrom: query.appliedFrom ?? null, appliedTo: query.appliedTo ?? null, includeArchived: Boolean(query.includeArchived) },
  }
}

export async function monthly(ownerId, query, timeZone) {
  const current = Temporal.Now.plainDateISO(timeZone)
  const end = query.appliedTo ? Temporal.PlainDate.from(query.appliedTo) : current
  const lastMonth = end.toPlainYearMonth()
  const start = query.appliedFrom ? Temporal.PlainDate.from(query.appliedFrom) : lastMonth.subtract({ months: query.months - 1 }).toPlainDate({ day: 1 })
  const firstMonth = start.toPlainYearMonth()
  const months = firstMonth.until(lastMonth, { largestUnit: 'month' }).months + 1
  if (months < 1 || months > 24 || Temporal.PlainDate.compare(start, end) > 0) return null
  const [result] = await Application.aggregate([
    { $match: { ...scope(ownerId, query.includeArchived), submittedAt: { $ne: null } } },
    { $facet: {
      counts: [{ $match: { appliedOn: { $gte: start.toString(), $lte: end.toString() } } },
        { $group: { _id: { $substrBytes: ['$appliedOn', 0, 7] }, count: { $sum: 1 } } }],
      unknown: [{ $match: { $expr: { $not: [knownDate] } } }, { $count: 'total' }],
    } },
  ]).option({ maxTimeMS: 5000 })
  const counts = new Map(result.counts.map(row => [row._id, row.count]))
  const series = Array.from({ length: months }, (_, i) => {
    const month = firstMonth.add({ months: i }).toString()
    return { month, count: counts.get(month) ?? 0 }
  })
  return { series, total: series.reduce((sum, row) => sum + row.count, 0),
    unknownDateCount: result.unknown[0]?.total ?? 0, appliedFrom: start.toString(), appliedTo: end.toString() }
}

export async function recent(ownerId) {
  const filter = scope(ownerId, false)
  const [applications, activities] = await Promise.all([
    Application.find(filter).select('company title status createdAt').sort(sortRecent).limit(5).maxTimeMS(5000).lean(),
    ApplicationActivity.aggregate([
      { $match: { ownerId: filter.ownerId } },
      { $sort: { recordedAt: -1, _id: -1 } },
      ...visibleParents({ active: true }), { $limit: 6 },
      { $project: { type: 1, application: 1, recordedAt: 1 } },
    ]).option({ maxTimeMS: 5000 }),
  ])
  return {
    applications: applications.map(({ _id, ...row }) => ({ id: String(_id), ...row })),
    activities: activities.map(({ _id, ...row }) => ({ id: String(_id), ...row })),
  }
}

export async function commitments(ownerId) {
  const owner = objectId(ownerId)
  const now = new Date()
  const [events, followUps] = await Promise.all([
    Interview.aggregate([
      { $match: { ownerId: owner, status: 'scheduled', startsAt: { $gte: now } } },
      ...visibleParents({ active: true }), { $sort: { startsAt: 1, _id: 1 } },
      { $facet: {
        counts: [{ $group: { _id: '$kind', count: { $sum: 1 } } }],
        next: [{ $limit: 5 }, { $project: { startsAt: 1, kind: 1, label: 1, application: 1 } }],
      } },
    ]).option({ maxTimeMS: 5000 }),
    Note.aggregate([
      { $match: { ownerId: owner, kind: 'follow_up', followUpState: 'pending', deletedAt: null } },
      ...visibleParents({ active: true }), { $sort: { dueAt: 1, _id: 1 } },
      { $facet: {
        counts: [{ $group: { _id: null, pending: { $sum: 1 }, overdue: { $sum: yes({ $lt: ['$dueAt', now] }) } } }],
        next: [{ $limit: 5 }, { $project: { dueAt: 1, label: 1, application: 1 } }],
      } },
    ]).option({ maxTimeMS: 5000 }),
  ])
  const counts = Object.fromEntries(events[0].counts.map(item => [item._id, item.count]))
  return {
    interviews: counts.interview ?? 0, assessments: counts.assessment ?? 0,
    pendingFollowUps: followUps[0].counts[0]?.pending ?? 0, overdueFollowUps: followUps[0].counts[0]?.overdue ?? 0,
    events: events[0].next.map(({ _id, ...row }) => ({ id: String(_id), ...row })),
    followUps: followUps[0].next.map(({ _id, ...row }) => ({ id: String(_id), ...row })),
  }
}
