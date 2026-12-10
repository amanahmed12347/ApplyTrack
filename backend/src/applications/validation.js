import { z } from 'zod'
import { statuses, employmentTypes, workModes, salaryPeriods, sorts } from '../../../shared/applications.js'

const requiredText = max => z.string().trim().min(1, 'Enter a value.').max(max)
const optionalText = max => z.string().trim().max(max).transform(value => value || null).nullable()
const choices = labels => z.enum(Object.keys(labels))
const calendarDate = z.iso.date()
function todayIn(timeZone) {
  const parts = new Intl.DateTimeFormat('en', {
    timeZone, year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(new Date())
  const get = type => parts.find(part => part.type === type).value
  return [get('year'), get('month'), get('day')].join('-')
}

export const appliedDate = zone => calendarDate.refine(value => value <= todayIn(zone), {
  message: 'Application date cannot be in the future.',
}).nullable()

const postingUrl = optionalText(2048).refine(value => {
  if (value === null) return true
  try {
    const url = new URL(value)
    return /^https?:\/\//i.test(value) && ['http:', 'https:'].includes(url.protocol) &&
      !url.username && !url.password && url.href.length <= 2048
  } catch {
    return false
  }
}, 'Enter an HTTP or HTTPS URL without credentials.')

const currencies = new Set(Intl.supportedValuesOf('currency'))
const amount = z.number().min(0).max(Number.MAX_SAFE_INTEGER).nullable()
const salary = z.strictObject({
  min: amount.optional(), max: amount.optional(),
  currency: z.string().trim().toUpperCase().refine(value => currencies.has(value), 'Enter a valid currency code.'),
  period: choices(salaryPeriods),
}).refine(value => {
  const { min, max } = value
  return (min != null || max != null) && (min == null || max == null || min <= max)
}, 'Enter an amount and make sure the minimum is no higher than the maximum.')
  .transform(({ min, max, currency, period }) => ({ min: min ?? null, max: max ?? null, currency, period }))

export const fields = {
  company: requiredText(200), title: requiredText(200),
  location: optionalText(300).optional(), employmentType: choices(employmentTypes).nullable().optional(),
  workMode: choices(workModes).nullable().optional(), salary: salary.nullable().optional(),
  source: optionalText(100).optional(), postingUrl: postingUrl.optional(),
  description: optionalText(50000).optional(),
}
const resumeId = z.string().regex(/^[a-f0-9]{24}$/i).transform(value => value.toLowerCase()).nullable().optional()
const contacts = z.array(z.strictObject({
  name: requiredText(100), role: z.enum(['recruiter', 'hr', 'other']),
  email: optionalText(254).refine(value => value === null || z.email().safeParse(value).success, 'Enter a valid email address.').optional(),
  phone: optionalText(50).optional(), notes: optionalText(1000).optional(),
})).max(10).transform(items => items.map(item => ({
  ...item, email: item.email ?? null, phone: item.phone ?? null, notes: item.notes ?? null,
}))).optional()
export const createSchema = zone => z.strictObject({
  ...fields, resumeId, contacts, appliedOn: appliedDate(zone).optional(), status: choices(statuses).default('saved'),
})
export const editSchema = zone => z.strictObject({
  ...fields, resumeId, contacts, appliedOn: appliedDate(zone).optional(), submitted: z.boolean().optional(),
  responseRecorded: z.boolean().optional(), firstResponseOn: appliedDate(zone).optional(),
  interviewReachedOverride: z.boolean().nullable().optional(),
}).partial().refine(data => !(data.submitted === false && data.appliedOn), {
  path: ['appliedOn'], message: 'Clear the application date before correcting the submission marker.',
})
export const statusSchema = zone => z.strictObject({
  status: choices(statuses), reason: optionalText(1000).optional(),
  effectiveOn: appliedDate(zone).optional(),
  appliedOn: appliedDate(zone).optional(),
  terminalReminderChoice: z.enum(['keep', 'cancel']).optional(),
})
export const archiveSchema = z.strictObject({ archived: z.boolean() })
export const duplicateSchema = z.strictObject({
  company: fields.company, title: fields.title, location: fields.location, postingUrl: fields.postingUrl,
  excludeApplicationId: resumeId,
})
export const repostSchema = zone => createSchema(zone).extend({ reason: requiredText(1000) })

const numeric = max => z.string().regex(/^[1-9]\d{0,5}$/).transform(Number).pipe(z.number().max(max))
const pagination = {
  page: numeric(10000).optional().default(1),
  limit: numeric(100).optional().default(20),
}
export const timelineQuery = z.strictObject(pagination)
const statusFilter = z.union([
  choices(statuses),
  z.array(choices(statuses)).min(1).max(7),
]).transform(value => Array.isArray(value) ? value : [value])

export const listQuery = z.strictObject({
  ...pagination,
  search: z.string().trim().max(100).optional(),
  status: statusFilter.optional(),
  employmentType: choices(employmentTypes).optional(),
  workMode: choices(workModes).optional(),
  appliedFrom: calendarDate.optional(), appliedTo: calendarDate.optional(),
  archived: z.enum(['true', 'false']).default('false'),
  includeNextActivity: z.enum(['true', 'false']).optional(),
  sort: choices(sorts).default('newest'),
}).refine(data => !(data.appliedFrom && data.appliedTo && data.appliedFrom > data.appliedTo), {
  path: ['appliedTo'], message: 'End date must be on or after the start date.',
})
