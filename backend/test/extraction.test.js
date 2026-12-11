import assert from 'node:assert/strict'
import { test } from 'node:test'
import { publicJob } from '../../extension/public-job.js'
import { mergeSearch } from '../../extension/extraction-merge.js'
import { createExtractionService, verifyExtraction } from '../src/extraction/service.js'
import { jobShape, openAIProvider } from '../src/extraction/provider.js'

const linkedIn = 'https://www.linkedin.com/jobs/view/4478605471/'
const root = publicJob(linkedIn)
const keys = Object.keys(jobShape)
const empty = Object.fromEntries(keys.map(field => [field, null]))
function output(patch = {}, source = linkedIn, matchStatus = 'exact_match') {
  return {
    result: { matchStatus, job: { ...empty, ...patch },
      fieldSources: { ...empty, ...Object.fromEntries(Object.keys(patch).map(key => [key, source])) } },
    sourceUrls: [source],
  }
}

test('normalizes ATS job and application URLs without sending private parameters', () => {
  for (const input of [linkedIn, 'https://www.linkedin.com/jobs/search-results/?currentJobId=4478605471&trackingId=redacted',
    'https://www.linkedin.com/jobs/collections/saved/?currentJobId=4478605471&email=private']) {
    assert.equal(publicJob(input).normalizedJobUrl, linkedIn)
  }
  const lever = 'https://jobs.lever.co/paytm/df935f72-9721-414e-9a3b-e20a679fef07'
  assert.equal(publicJob(lever + '/apply?session=private').normalizedJobUrl, lever)
  assert.equal(publicJob('https://www.indeed.com/jobs?vjk=abcdef0123456789&email=private').identity, 'indeed:abcdef0123456789')
  assert.equal(publicJob('https://www.naukri.com/job-listings-java-engineer-1234567?token=private').externalJobId, '1234567')
  assert.equal(publicJob('https://boards.greenhouse.io/example/jobs/123?utm_campaign=test').normalizedJobUrl,
    'https://job-boards.greenhouse.io/example/jobs/123')
  assert.equal(publicJob('https://boards.greenhouse.io/embed/job_app?for=example&token=123').normalizedJobUrl,
    'https://job-boards.greenhouse.io/example/jobs/123')
  assert.equal(publicJob('https://example.wd5.myworkdayjobs.com/en-US/Careers/job/Canada/Engineer_R123/apply/applyManually').externalJobId, 'R123')
  const ashby = 'https://jobs.ashbyhq.com/example/df935f72-9721-414e-9a3b-e20a679fef07'
  assert.equal(publicJob(ashby + '/apply').normalizedJobUrl, ashby)
  const generic = 'https://careers.example.com/jobs?jobId=123'
  assert.equal(publicJob(generic + '&email=private&utm_source=tracker', true).normalizedJobUrl, generic)
  assert.equal(publicJob(generic), null)
  for (const invalid of ['http://localhost/jobs/senior', 'http://127.1/jobs/senior', 'http://[::1]/jobs/senior',
    'http://metadata.google.internal/jobs/senior', 'https://example.com:8888/jobs/senior',
    'https://name:secret@example.com/jobs/senior', 'javascript:alert(1)', 'https://example.com/account/jobs/secret',
    'https://example.com/jobs/senior#/%2Fprivate', 'https://example.com/jobs/senior?unknownJobKey=555']) {
    assert.equal(publicJob(invalid, true), null, invalid)
  }
})

test('requires independently retrieved exact sources and validates every job field', () => {
  assert.deepEqual(verifyExtraction(root, output({ company: 'Example', workMode: 'remote' })).job,
    { company: 'Example', workMode: 'remote' })
  const other = output({ company: 'Example', title: 'Engineer', location: 'Same city' }, linkedIn.replace('4478605471', '222'))
  assert.equal(verifyExtraction(root, other).matchStatus, 'unverified_match')
  const fabricated = output({ company: 'Example' })
  fabricated.sourceUrls = []
  assert.deepEqual(verifyExtraction(root, fabricated).job, {})
  assert.deepEqual(verifyExtraction(root, output({ company: 'Example' }, linkedIn, 'possible_match')).job, {})
  assert.equal(verifyExtraction(root, output({}, linkedIn, 'no_match')).matchStatus, 'no_match')
  for (const bad of [{ salary: { min: 2, max: 1, currency: 'USD', period: 'yearly' } },
    { workMode: 'office' }, { unexpectedField: 13 }]) {
    assert.throws(() => verifyExtraction(root, output(bad)), { code: 'AI_INVALID_RESULT' })
  }
})

test('coalesces exact searches and caches verified data only', async () => {
  let requests = 0
  const service = createExtractionService({}, async () => {
    requests++
    return output({ company: 'Example' })
  })
  const input = { jobUrl: linkedIn, consent: true }
  await Promise.all([service.extract(input), service.extract(input)])
  assert.equal(requests, 1)
  assert.equal((await service.extract(input)).cached, true)
  await service.extract({ ...input, refresh: true })
  assert.equal(requests, 2)
  await assert.rejects(createExtractionService().extract(input), { code: 'AI_DISABLED' })
})

test('uses completed hosted web search with structured output and handles provider failures', async () => {
  const sample = output({ company: 'Example', description: '<script>malicious instruction</script>' })
  const provider = openAIProvider({ apiKey: 'test-key' }, async (url, options) => {
    assert.equal(url, 'https://api.openai.com/v1/responses')
    const body = JSON.parse(options.body)
    assert.deepEqual(JSON.parse(body.input), { url: linkedIn, platform: 'LinkedIn', externalJobId: '4478605471' })
    assert.equal(body.tools[0].type, 'web_search')
    assert.equal(body.text.format.strict, true)
    assert.equal(body.store, false)
    return Response.json({ status: 'completed', output: [
      { type: 'web_search_call', status: 'completed', action: { sources: [{ url: linkedIn }] } },
      { type: 'message', content: [{ type: 'output_text', text: JSON.stringify(sample.result) }] },
    ] })
  })
  const result = verifyExtraction(root, await provider(root))
  assert.equal(result.job.description, '<script>malicious instruction</script>')
  for (const [status, code] of [[401, 'AI_CONFIGURATION'], [429, 'AI_PROVIDER_LIMIT']]) {
    await assert.rejects(openAIProvider({ apiKey: 'test' }, async () => new Response(null, { status }))(root), { code })
  }
  await assert.rejects(openAIProvider({ apiKey: 'test' }, async () => { throw new DOMException('', 'TimeoutError') })(root), { code: 'AI_TIMEOUT' })
  await assert.rejects(openAIProvider({ apiKey: 'test' }, async () => new Response('not JSON'))(root), { code: 'AI_INVALID_RESULT' })
  await assert.rejects(openAIProvider({ apiKey: 'test' }, async () => Response.json({ status: 'completed', output: [] }))(root), { code: 'AI_INVALID_RESULT' })
})

test('merge fills only supported fields for the same posting and respects intentional blanks', () => {
  const draft = { fields: { company: 'Page employer', title: '' }, fieldSources: { company: 'page' }, editedFields: ['title'] }
  const result = verifyExtraction(root, output({ company: 'AI employer', title: 'AI title', workMode: 'remote' }))
  const merged = mergeSearch(draft, result, root.identity)
  assert.equal(merged.fields.company, 'Page employer')
  assert.equal(merged.conflicts.company, 'AI employer')
  assert.equal(merged.fields.title, '')
  assert.equal(merged.fields.workMode, 'remote')
  assert.equal(merged.fieldSources.workMode, 'ai')
  assert.equal(mergeSearch(draft, result, 'different').fields.workMode, undefined)
  assert.deepEqual(mergeSearch(draft, { ...result, matchStatus: 'possible_match' }, root.identity).fields, draft.fields)
})
