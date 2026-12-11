import { apiOrigin, webOrigin } from './origins.js'
import { extract } from './content/extract.js'
import { linkedin } from './content/linkedin.js'
import { indeed } from './content/indeed.js'
import { naukri } from './content/naukri.js'
import { publicJob } from './public-job.js'
import { changedFields, mergeSearch, needsSearch } from './extraction-merge.js'

const storage = chrome.storage.session
const popup = chrome.runtime.getURL('popup.html')
function safeOrigin(origin) {
  if (!URL.canParse(origin)) return false
  const url = new URL(origin)
  return url.origin === origin && (url.protocol === 'https:' || (url.protocol === 'http:' && url.hostname === 'localhost'))
}
const validConfig = [apiOrigin, webOrigin].every(safeOrigin)
const invalidConfig = () => new Error('Invalid ApplyTrack connection settings.')

async function request(path, token, { method = 'GET', data, key, signal = AbortSignal.timeout(10000) } = {}) {
  if (!validConfig) throw invalidConfig()
  let response
  try {
    response = await fetch(apiOrigin + '/api/v1/extension' + path, {
      method, credentials: 'omit', redirect: 'error', cache: 'no-store',
      signal,
      headers: {
        Authorization: 'Bearer ' + token,
        ...(data && { 'Content-Type': 'application/json' }),
        ...(key && { 'Idempotency-Key': key }),
      },
      body: data && JSON.stringify(data),
    })
  } catch {
    throw new Error('ApplyTrack could not respond. Check your connection and retry.')
  }
  if (response.status === 204) return null
  const result = await response.json().catch(() => ({}))
  if (!response.ok) {
    const fields = result.error?.fields?.map(field => [field.path, field.message].filter(Boolean).join(' · '))
    const error = new Error(fields?.length ? fields.join(' / ') : result.error?.message || 'ApplyTrack could not complete the request.')
    error.status = response.status
    error.details = result.error?.details
    error.code = result.error?.code
    throw error
  }
  if (!Object.hasOwn(result, 'data')) throw new Error('ApplyTrack returned an unexpected response. Retry the request.')
  return result.data
}

const state = async () => storage.get(['connection', 'draft', 'saved', 'aiPreferences'])
let activeSearch
const pagePreferences = { enabled: false, mode: 'page' }
const queueWork = action => {
  const run = queue.then(action)
  queue = run.catch(() => {})
  return run
}
function open(path) {
  if (!validConfig) throw invalidConfig()
  return chrome.tabs.create({ url: webOrigin + path }).then(() => null)
}
async function current(context) {
  if (!context?.tabId) return !context?.url
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true })
    return tab?.id === context.tabId && (tab.url ?? '') === context.url
  } catch {
    return false
  }
}

async function detect() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true })
  const context = { tabId: tab?.id ?? null, url: tab?.url ?? '' }
  const manual = { context, fields: {}, warnings: ['Extraction failed. Try Re-extract or enter the details manually.'] }
  if (!tab?.id || !/^https?:\/\//i.test(context.url)) return manual
  const { hostname } = new URL(context.url)
  const adapter = [linkedin, indeed, naukri].find(item => item.host.test(hostname))
  const config = adapter ? { ...adapter, host: undefined, pathId: adapter.pathId?.source } : {}
  let result
  try {
    const responses = await chrome.scripting.executeScript({
      target: { tabId: tab.id }, func: extract, args: [config, context.url, adapter === linkedin ? 2500 : 1400],
    })
    result = responses[0]?.result
  } catch {
    return manual
  }
  if (!result || !await current(context)) throw new Error('The page changed during extraction. Re-extract to review the current posting.')
  return { ...result, context }
}

async function currentPosting(draft) {
  if (!await current(draft.context)) return false
  if (!draft.selectionId || !draft.context.url) return true
  const url = new URL(draft.context.url)
  if (!linkedin.host.test(url.hostname) || linkedin.pathId.test(url.pathname) || url.searchParams.has(linkedin.selected)) return true
  const fresh = await detect()
  return fresh.fields.externalPostingId === draft.selectionId
}

async function requireCurrent(draft) {
  if (!await currentPosting(draft)) {
    throw new Error('The page or selected job changed. Re-extract before saving the current posting.')
  }
}

const commands = {
  async status() {
    const { connection, draft, saved, aiPreferences = pagePreferences } = await state()
    if (!connection) return { draft, warning: validConfig ? undefined : invalidConfig().message }
    let warning
    let capability
    try {
      const info = await request('/ping', connection.token)
      capability = { available: info.aiSearch === true, scoped: info.scopes?.includes('jobs:extract') === true }
    } catch (error) {
      if (error.status === 401) {
        await storage.remove(['connection', 'saved'])
        return { warning: error.message, draft }
      }
      warning = error.message
    }
    const base = { expiresAt: connection.expiresAt, warning, capability, aiPreferences }
    if (draft?.fields.source === linkedin.source && draft.edited === false && !draft.pending && !draft.aiSearch) {
      return { ...base, refresh: true }
    }
    if (saved?.context && !await currentPosting(saved)) {
      return { ...base, refresh: true }
    }
    const stale = draft && !draft.pending && !await currentPosting(draft)
    if (stale && draft.edited === false && draft.aiSearch && draft.aiSearch.state !== 'pending') {
      return { ...base, refresh: true }
    }
    if (stale) {
      warning = 'The active page changed. Re-extract to review the current posting.'
    }
    if (draft?.aiSearch?.state === 'pending' && draft.aiSearch.id !== activeSearch?.id) {
      draft.aiSearch = { state: 'error', warnings: ['AI search was interrupted. Search again when ready.'] }
      await storage.set({ draft })
    }
    return { ...base, draft, saved, warning }
  },
  async pair({ token }) {
    if (typeof token !== 'string' || !token) throw new Error('Paste the pairing token from Account security.')
    if (token.length > 2048 || !/^[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+){2}$/.test(token)) {
      throw new Error('This clipboard text is not an ApplyTrack pairing token. Use Copy token in Account security and paste again.')
    }
    const info = await request('/ping', token)
    const previous = await state()
    if ((previous.connection?.accountId ?? previous.draft?.accountId) !== info.accountId) {
      await storage.remove(['draft', 'saved'])
    }
    await storage.set({ connection: { token, expiresAt: info.expiresAt, accountId: info.accountId } })
    return { expiresAt: info.expiresAt }
  },
  async disconnect() {
    activeSearch?.controller.abort()
    const { connection } = await state()
    try {
      if (connection) await request('/session', connection.token, { method: 'DELETE' })
    } catch (error) {
      if (error.status !== 401) return storage.clear().then(() => ({ warning: 'Local data cleared. Revoke the session in Account security when ApplyTrack is reachable.' }))
    }
    await storage.clear()
    return {}
  },
  dashboard: () => open('/workspace'),
  security: () => open('/workspace/security'),
  application({ id }) {
    if (!/^[a-f0-9]{24}$/.test(id)) throw new Error('Invalid application link.')
    return open('/workspace/applications/' + id)
  },
  async detect({ pageOnly } = {}) {
    const { connection, draft } = await state()
    if (draft?.pending) throw new Error('Retry the pending save before extracting another posting.')
    const detected = await detect()
    activeSearch?.controller.abort()
    const nextDraft = { ...detected, edited: false, selectionId: detected.fields.externalPostingId,
      detectedUrl: detected.fields.postingUrl, fieldSources: Object.fromEntries(
        Object.entries(detected.fields).filter(([, value]) => value).map(([key]) => [key, 'page'])),
      accountId: connection?.accountId, fields: { status: 'saved', ...detected.fields } }
    if (draft?.context.url === nextDraft.context.url && draft.selectionId === nextDraft.selectionId) {
      const edits = draft.editedFields ?? (draft.edited ? Object.keys(draft.fields) : [])
      for (const key of edits) {
        nextDraft.fields[key] = draft.fields[key]
        nextDraft.fieldSources[key] = 'manual'
      }
      nextDraft.editedFields = edits
      nextDraft.edited = edits.length > 0
    }
    await storage.set({ draft: nextDraft })
    await storage.remove('saved')
    if (!pageOnly) {
      const { aiPreferences } = await state()
      if (aiPreferences?.enabled && (aiPreferences.mode === 'ai' || (aiPreferences.mode === 'hybrid' && needsSearch(nextDraft)))) {
        try {
          return await commands.startAI({ automatic: true })
        } catch (error) {
          nextDraft.aiSearch = { state: 'error', warnings: [error.message] }
          await storage.set({ draft: nextDraft })
        }
      }
    }
    return nextDraft
  },
  async aiSettings({ enabled, mode }) {
    if (typeof enabled !== 'boolean' || !['page', 'ai', 'hybrid'].includes(mode)) throw new Error('Invalid extraction settings.')
    if (!enabled) await commands.cancelAI()
    const aiPreferences = { enabled, mode: enabled ? mode : 'page' }
    await storage.set({ aiPreferences })
    return aiPreferences
  },
  async previewAI() {
    const { draft } = await state()
    if (!draft || !await currentPosting(draft)) throw new Error('Open the job and extract the current page first.')
    const url = draft.context.url
    const known = publicJob(url) ?? (draft.selectionId ? publicJob(draft.detectedUrl) : null)
    const target = known ?? publicJob(url, true)
    if (!target) throw new Error('This tab does not have a supported public job URL.')
    return { url: target.normalizedJobUrl, generic: !known }
  },
  async aiDraft() {
    const { draft, connection } = await state()
    return { draft, connected: Boolean(connection) }
  },
  async startAI({ genericApproved = false, refresh = false, automatic = false }) {
    const { draft, connection, aiPreferences } = await state()
    if (!connection || !aiPreferences?.enabled) throw new Error('Enable AI search to continue.')
    if (!draft || draft.pending) throw new Error('Finish the pending save before searching.')
    const { url, generic } = await commands.previewAI()
    if (generic && genericApproved !== true) {
      throw new Error(automatic ? 'Review the public URL and select Search with AI for this company site.' : 'Approve the public URL before searching.')
    }
    if (activeSearch && draft.aiSearch?.id === activeSearch.id) return draft
    activeSearch?.controller.abort()
    const search = { id: crypto.randomUUID(), controller: new AbortController() }
    activeSearch = search
    const target = publicJob(url, generic)
    const started = { ...draft, aiSearch: { id: search.id, state: 'pending' } }
    await storage.set({ draft: started })
    const finish = (result, error) => queueWork(async () => {
      if (activeSearch !== search) return
      try {
        const { draft: latest } = await state()
        if (latest?.aiSearch?.id !== search.id) return
        let failure = error?.message
        if (!failure && (result.identity !== target.identity || !await currentPosting(latest).catch(() => false))) {
          failure = 'The selected job changed. Search again on the current page.'
        }
        await storage.set({ draft: failure
          ? { ...latest, aiSearch: { state: 'error', warnings: [failure] } }
          : mergeSearch(latest, result, target.identity) })
        if (error?.status === 401) await storage.remove('connection')
      } finally {
        activeSearch = undefined
      }
    })
    request('/extract-job', connection.token, {
      method: 'POST', data: { jobUrl: url, consent: true, genericApproved: generic, refresh: refresh === true },
      signal: AbortSignal.any([search.controller.signal, AbortSignal.timeout(26000)]),
    }).then(result => finish(result), error => finish(null, error)).catch(() => {})
    return started
  },
  async cancelAI() {
    activeSearch?.controller.abort()
    activeSearch = undefined
    const { draft } = await state()
    if (!draft?.aiSearch || draft.aiSearch.state !== 'pending') return draft
    const cancelled = { ...draft, aiSearch: { state: 'error', warnings: ['AI search cancelled.'] } }
    await storage.set({ draft: cancelled })
    return cancelled
  },
  async draft({ fields }) {
    const { draft } = await state()
    if (!draft || draft.pending) return null
    const edits = changedFields(draft.fields, fields)
    const fieldSources = { ...draft.fieldSources }
    for (const field of edits) fieldSources[field] = 'manual'
    await storage.set({ draft: { ...draft, fields, fieldSources, edited: true, matches: null,
      editedFields: [...new Set([...(draft.editedFields ?? (draft.edited ? Object.keys(draft.fields) : [])), ...edits])] } })
    return null
  },
  async save({ fields, separate }) {
    const { connection, draft } = await state()
    if (!connection) throw new Error('Pair the extension to continue.')
    if (!draft) throw new Error('Open a posting or enter the job details first.')
    if (draft.aiSearch?.state === 'pending') throw new Error('Wait for AI search or cancel it before saving.')
    const token = connection.token
    let pending = draft.pending
    if (!pending) {
      await requireCurrent(draft)
      const { company, title, location, postingUrl } = fields
      const input = { company, title, location, postingUrl }
      const matches = await request('/applications/duplicate-check', token, { method: 'POST', data: input })
      const approval = matches.possible.map(item => item.id).join(',')
      if (matches.confirmed.length || (approval && separate !== approval)) {
        await storage.set({ draft: { ...draft, fields, matches } })
        return { matches }
      }
      await requireCurrent(draft)
      pending = { key: crypto.randomUUID(), fields }
      await storage.set({ draft: { ...draft, fields, pending, accountId: connection.accountId } })
    }
    try {
      const saved = await request('/applications', token, { method: 'POST', key: pending.key, data: pending.fields })
      const review = draft.fields.source === linkedin.source
        ? { ...saved, context: draft.context, selectionId: draft.selectionId } : saved
      await storage.set({ saved: review, draft: null })
      return { saved }
    } catch (error) {
      if (error.status >= 400 && error.status < 500 && ![401, 408, 429].includes(error.status)) {
        await storage.set({ draft: { ...draft, fields: pending.fields, pending: null } })
      }
      if (error.code === 'DUPLICATE_APPLICATION' && error.details?.applicationId) {
        const item = await request('/applications/' + error.details.applicationId, token)
        const matches = { confirmed: [{ ...item, archived: Boolean(item.archivedAt), reasons: ['Same posting identity'] }], possible: [] }
        await storage.set({ draft: { ...draft, fields: pending.fields, pending: null, matches } })
        return { matches }
      }
      throw error
    }
  },
}

let queue = Promise.resolve()
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (sender.id !== chrome.runtime.id || sender.url !== popup || sender.tab ||
      !message || !Object.hasOwn(commands, message.command)) return false

  const run = queueWork(() => commands[message.command](message))
  run.then(data => sendResponse({ data }), error => sendResponse({ error: error.message }))
  return true
})
