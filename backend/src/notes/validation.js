import { z } from 'zod'
import { instant, text, title, zone } from '../scheduling/validation.js'

export const noteKinds = ['general', 'interview_questions', 'email_reference', 'follow_up']
export const followStates = ['pending', 'completed', 'cancelled']
const scheduleFields = {
  dueAt: instant.optional(),
  dueLocal: z.iso.datetime({ local: true }).refine(value => !value.endsWith('Z')).optional(),
  dueOccurrence: z.enum(['earlier', 'later']).optional(),
  timeZone: zone.optional(),
  reminderOffset: z.number().int().min(0).max(43200).nullable().optional(),
  overdueReminderChoice: z.enum(['send_now', 'skip']).optional(),
  confirmTerminalSchedule: z.boolean().optional(),
}
const body = z.string().trim().max(10000)
export const createNote = z.strictObject({
  kind: z.enum(noteKinds).default('general'), body: body.default(''), label: title.optional(), ...scheduleFields,
}).refine(data => data.kind === 'follow_up' ? Boolean(data.label && data.timeZone && (data.dueAt || data.dueLocal))
  : Boolean(data.body && !data.label && !Object.keys(scheduleFields).some(field => data[field] !== undefined)),
{ path: ['body'], message: 'Enter note text, or a follow-up title, due time and time zone.' })
export const patchNote = z.strictObject({
  body: body.optional(), label: title.optional(), kind: z.enum(['general', 'interview_questions', 'email_reference']).optional(),
  ...scheduleFields,
})
export const completeNote = z.strictObject({ completedAt: instant.optional(), outcome: text(2000).optional() })
export const cancelNote = z.strictObject({ reason: text(1000).optional() })
