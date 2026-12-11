import { z } from 'zod'
import { publicJob } from '../../../extension/public-job.js'
import { fields } from '../applications/validation.js'
import { HttpError } from '../http.js'
import { jobShape, modelOutput, openAIProvider } from './provider.js'

export const extractionInput = z.strictObject({
  jobUrl: z.string().min(1).max(2048), consent: z.literal(true),
  genericApproved: z.boolean().default(false), refresh: z.boolean().default(false),
})

const verifiedJob = z.strictObject({
  company: fields.company.nullable(), title: fields.title.nullable(), location: fields.location,
  employmentType: fields.employmentType, workMode: fields.workMode, salary: fields.salary, description: fields.description,
})

function exactPostingSource(url, target, genericApproved) {
  const source = publicJob(url, genericApproved)
  if (source?.identity !== target.identity) return false
  const path = new URL(url).pathname
  if (target.platform === 'LinkedIn') return path.startsWith('/jobs/view/')
  if (target.platform === 'Indeed') return path === '/viewjob'
  return !/\/apply(?:\/|$)/i.test(path)
}

export function verifyExtraction(target, payload, genericApproved) {
  const parsed = modelOutput.safeParse(payload.result)
  if (!parsed.success) throw new HttpError(502, 'AI_INVALID_RESULT', 'AI search returned invalid job fields.')
  const verified = verifiedJob.safeParse(parsed.data.job)
  if (!verified.success) throw new HttpError(502, 'AI_INVALID_RESULT', 'AI search returned invalid job fields.')
  const exactSources = new Set((Array.isArray(payload.sourceUrls) ? payload.sourceUrls.slice(0, 250) : [])
    .filter(url => exactPostingSource(url, target, genericApproved))
    .map(url => publicJob(url, genericApproved).normalizedJobUrl))
  const fieldSources = {}
  const job = {}
  const sources = new Map()
  if (parsed.data.matchStatus === 'exact_match') {
    for (const field of Object.keys(jobShape)) {
      const value = verified.data[field]
      const evidence = parsed.data.fieldSources[field]
      const url = publicJob(evidence, genericApproved)?.normalizedJobUrl
      if (value == null || !exactSources.has(url) || !exactPostingSource(evidence, target, genericApproved)) continue
      if (!sources.has(url)) sources.set(url, { id: 'posting_' + (sources.size + 1), url, title: 'Matching public posting' })
      job[field] = value
      fieldSources[field] = { method: 'ai_search', sourceIds: [sources.get(url).id] }
    }
  }
  const exact = Object.keys(job).length > 0
  const matchStatus = exact ? 'exact_match' : parsed.data.matchStatus === 'exact_match' ? 'unverified_match' : parsed.data.matchStatus
  return {
    ...target, matchStatus, job, fieldSources, verificationRequired: true,
    sources: [...sources.values()],
    warnings: [exact ? 'Review the extracted fields. Current availability is unverified.' : 'No verified facts were found for this exact posting.'],
  }
}

export function createExtractionService(config, injectedProvider) {
  const enabled = Boolean(config?.enabled && config.apiKey)
  const provider = injectedProvider ?? (enabled ? openAIProvider(config) : null)
  const cache = new Map()
  const pending = new Map()
  const ttl = config?.cacheMs ?? 300000
  const max = 128
  return {
    available: Boolean(provider),
    async extract(input) {
      const target = publicJob(input.jobUrl, input.genericApproved)
      if (!target) throw new HttpError(422, 'AI_PUBLIC_URL_REQUIRED', 'Use a public job posting URL. Review and approve company-site URLs before searching.')
      if (!provider) throw new HttpError(503, 'AI_DISABLED', 'AI search is unavailable. You can still extract from the page.')
      const key = target.normalizedJobUrl
      const now = Date.now()
      for (const [id, entry] of cache) if (entry.expires <= now) cache.delete(id)
      const cached = cache.get(key)
      if (cached && !input.refresh) return { ...cached.result, cached: true }
      if (pending.has(key)) return pending.get(key)
      if (pending.size >= 8) throw new HttpError(429, 'AI_BUSY', 'AI search is busy. Try again shortly.')
      const work = Promise.resolve().then(() => provider(target)).then(payload => {
        const result = verifyExtraction(target, payload, input.genericApproved)
        if (result.matchStatus === 'exact_match' && ttl > 0) {
          if (cache.size >= max) cache.delete(cache.keys().next().value)
          cache.set(key, { result, expires: Date.now() + ttl })
        }
        return { ...result, cached: false }
      }).finally(() => pending.delete(key))
      pending.set(key, work)
      return work
    },
  }
}
