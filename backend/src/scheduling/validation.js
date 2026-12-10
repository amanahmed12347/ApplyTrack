import { Temporal } from '@js-temporal/polyfill'
import { z } from 'zod'
import { HttpError } from '../http.js'

export const kinds = ['interview', 'assessment']
export const eventStates = ['scheduled', 'completed', 'cancelled', 'no_show']
export const reminderStates = ['pending', 'processing', 'sent', 'cancelled', 'expired', 'failed']
export const text = max => z.string().trim().max(max).transform(value => value || null).nullable()
export const title = z.string().trim().min(1).max(200)
export const objectId = z.string().regex(/^[a-f0-9]{24}$/i)
export const zone = z.string().max(100).refine(value => {
  if (/^[+-]/.test(value)) return false
  try {
    Intl.DateTimeFormat('en', { timeZone: value })
    return true
  } catch {
    return false
  }
}, 'Choose a valid IANA time zone.')
export const instant = z.iso.datetime({ offset: true }).transform(value => new Date(value))
const local = z.iso.datetime({ local: true }).refine(value => !value.endsWith('Z'))
const occurrence = z.enum(['earlier', 'later'])

export function resolveTime(data, prefix, required = true) {
  const date = data[prefix + 'At']
  const value = data[prefix + 'Local']
  const choice = data[prefix + 'Occurrence']
  const path = prefix + 'Local'
  const invalid = message => new HttpError(422, 'INVALID_TIME', message, [{ path, message }])
  if (date && value) throw invalid('Supply either an instant or a local time.')
  if (date) return date
  if (!value) {
    if (required) throw invalid('Choose a date and time.')
    return null
  }
  const plain = Temporal.PlainDateTime.from(value)
  const earlier = plain.toZonedDateTime(data.timeZone, { disambiguation: 'earlier' })
  const later = plain.toZonedDateTime(data.timeZone, { disambiguation: 'later' })
  if (!earlier.toPlainDateTime().equals(plain) || !later.toPlainDateTime().equals(plain)) {
    throw invalid('This local time does not exist because the clocks change. Choose another time.')
  }
  if (earlier.epochMilliseconds !== later.epochMilliseconds && !choice) {
    throw new HttpError(422, 'AMBIGUOUS_TIME', 'This local time occurs twice. Choose an offset.', [{
      path, message: 'Choose which occurrence to use.',
    }], { field: prefix, earlier: earlier.offset, later: later.offset })
  }
  return new Date((choice === 'later' ? later : earlier).epochMilliseconds)
}

export const offsets = z.array(z.number().int().min(1).max(43200)).max(5)
  .refine(values => new Set(values).size === values.length, 'Use distinct reminder offsets.')
const times = z.array(instant).max(5).refine(values => new Set(values.map(Number)).size === values.length, 'Use distinct reminder times.')
const meetingUrl = text(2048).refine(value => {
  if (!value) return true
  try {
    const url = new URL(value)
    return /^https?:\/\//i.test(value) && !url.username && !url.password
  } catch {
    return false
  }
}, 'Enter an HTTP or HTTPS link without credentials.')

const details = {
  label: title, round: z.number().int().positive().max(1000).nullable().optional(),
  channel: z.enum(['video', 'phone', 'in_person', 'other']).nullable().optional(),
  meetingUrl: meetingUrl.optional(), location: text(300).optional(),
  instructions: text(10000).optional(), notes: text(10000).optional(),
  outcome: text(2000).optional(),
}
const schedule = {
  startsAt: instant.optional(), endsAt: instant.nullable().optional(),
  startsLocal: local.optional(), endsLocal: local.nullable().optional(),
  startsOccurrence: occurrence.optional(), endsOccurrence: occurrence.optional(),
  timeZone: zone, reminderOffsets: offsets.optional(), reminderTimes: times.optional(),
  confirmPast: z.boolean().optional(), confirmOverlap: z.boolean().optional(),
  confirmTerminalSchedule: z.boolean().optional(),
  overdueReminderChoice: z.enum(['skip', 'send_now']).optional(),
}
export const createEvent = z.strictObject({ ...details, ...schedule, kind: z.enum(kinds) })
export const editEvent = z.strictObject(details).partial()
export const rescheduleEvent = z.strictObject({ ...schedule, reason: text(1000).optional() })
export const cancelEvent = z.strictObject({ reason: text(1000).optional() })
export const completeEvent = z.strictObject({
  status: z.enum(['completed', 'no_show']), outcome: text(2000).optional(),
  notes: text(10000).optional(), completedAt: instant.optional(),
})
const due = {
  dueAt: instant.optional(), dueLocal: local.optional(), dueOccurrence: occurrence.optional(),
  timeZone: zone, overdueReminderChoice: z.enum(['send_now']).optional(),
}
export const createReminder = z.strictObject({
  ...due, label: title, kind: z.enum(['custom', 'follow_up']).default('custom'),
  applicationId: objectId.nullable().optional(), confirmTerminalSchedule: z.boolean().optional(),
}).refine(value => value.kind !== 'follow_up' || value.applicationId, {
  path: ['applicationId'], message: 'Choose an application for the follow-up.',
})
export const editReminder = z.strictObject({
  ...due, label: title, confirmTerminalSchedule: z.boolean(),
}).partial()
export const preferencesSchema = z.strictObject({ inApp: z.boolean(), eventOffsetsMinutes: offsets, timeZone: zone })
export const boolQuery = z.enum(['true', 'false']).transform(value => value === 'true')
const numberQuery = max => z.string().regex(/^[1-9]\d{0,5}$/).transform(Number).pipe(z.number().max(max))
export const pagination = { page: numberQuery(10000).optional().default(1), limit: numberQuery(100).optional().default(20) }
export const bounds = { from: instant.optional(), to: instant.optional() }
