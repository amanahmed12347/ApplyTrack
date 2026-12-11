import { apiOrigin, webOrigin } from './origins.js'
import { extract } from './content/extract.js'
import { linkedin } from './content/linkedin.js'
import { indeed } from './content/indeed.js'
import { naukri } from './content/naukri.js'

const storage = chrome.storage.session
const popup = chrome.runtime.getURL('popup.html')
function safeOrigin(origin) {
  if (!URL.canParse(origin)) return false
  const url = new URL(origin)
  return url.origin === origin && (url.protocol === 'https:' || (url.protocol === 'http:' && url.hostname === 'localhost'))
}
const validConfig = [apiOrigin, webOrigin].every(safeOrigin)
const invalidConfig = () => new Error('Invalid ApplyTrack connection settings.')

async function request(path, token, { method = 'GET', data, key } = {}) {
  if (!validConfig) throw invalidConfig()
  let response
  try {
    response = await fetch(apiOrigin + '/api/v1/extension' + path, {
      method, credentials: 'omit', redirect: 'error', cache: 'no-store',
      signal: AbortSignal.timeout(10000),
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

const state = async () => storage.get(['connection', 'draft', 'saved'])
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
    const { connection, draft, saved } = await state()
    if (!connection) return { draft, warning: validConfig ? undefined : invalidConfig().message }
    let warning
    try {
      await request('/ping', connection.token)
    } catch (error) {
      if (error.status === 401) {
        await storage.remove(['connection', 'saved'])
        return { warning: error.message, draft }
      }
      warning = error.message
    }
    if (draft?.fields.source === linkedin.source && draft.edited === false && !draft.pending) {
      return { expiresAt: connection.expiresAt, warning, refresh: true }
    }
    if (saved?.context && !await currentPosting(saved)) {
      return { expiresAt: connection.expiresAt, warning, refresh: true }
    }
    const stale = draft && !draft.pending && !await currentPosting(draft)
    if (stale) {
      warning = 'The active page changed. Re-extract to review the current posting.'
    }
    return { expiresAt: connection.expiresAt, draft, saved, warning }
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
  async detect() {
    const { connection, draft } = await state()
    if (draft?.pending) throw new Error('Retry the pending save before extracting another posting.')
    const detected = await detect()
    const nextDraft = { ...detected, edited: false, selectionId: detected.fields.externalPostingId,
      accountId: connection?.accountId, fields: { status: 'saved', ...detected.fields } }
    await storage.set({ draft: nextDraft })
    await storage.remove('saved')
    return nextDraft
  },
  async draft({ fields }) {
    const { draft } = await state()
    if (!draft || draft.pending) return null
    await storage.set({ draft: { ...draft, fields, edited: true, matches: null } })
    return null
  },
  async save({ fields, separate }) {
    const { connection, draft } = await state()
    if (!connection) throw new Error('Pair the extension to continue.')
    if (!draft) throw new Error('Open a posting or enter the job details first.')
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

  const run = queue.then(() => commands[message.command](message))
  queue = run.catch(() => {})
  run.then(data => sendResponse({ data }), error => sendResponse({ error: error.message }))
  return true
})
