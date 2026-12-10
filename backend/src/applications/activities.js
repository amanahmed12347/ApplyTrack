import { ApplicationActivity } from './models.js'

export async function appendActivities(application, events, session) {
  if (!events.length) return
  const recordedAt = new Date()
  await ApplicationActivity.insertMany(events.map(event => ({
    ...event,
    ownerId: application.ownerId,
    applicationId: application._id,
    recordedAt,
    occurredAt: event.effectiveOn ? new Date(event.effectiveOn + 'T12:00:00.000Z') : recordedAt,
  })), { session })
}
