import { statuses, employmentTypes, workModes, salaryPeriods } from './fields.js'
import { changedFields } from './extraction-merge.js'

const byId = id => document.getElementById(id)
const job = byId('job')
let draft
let separate
let savedId
let preferences = { enabled: false, mode: 'page' }
let capability
let pollTimer

async function send(command, payload) {
  const result = await chrome.runtime.sendMessage({ command, ...payload })
  if (result?.error) throw new Error(result.error)
  return result?.data
}

function notice(message, error = false) {
  const element = byId('notice')
  element.textContent = message || ''
  element.hidden = !message
  element.classList.toggle('error', error)
}

function optionList(name, options, blank = 'Select') {
  const select = job.elements.namedItem(name)
  if (blank) select.add(new Option(blank, ''))
  for (const [value, label] of Object.entries(options)) select.add(new Option(label, value))
}
optionList('status', statuses, '')
optionList('employmentType', employmentTypes, 'Unspecified')
optionList('workMode', workModes, 'Unspecified')
optionList('period', salaryPeriods, 'Unspecified')

function view(id) {
  for (const section of ['pair', 'review', 'complete']) byId(section).hidden = section !== id
}

function showConnection(expiresAt) {
  byId('connection').textContent = expiresAt
    ? 'Connected · expires ' + new Date(expiresAt).toLocaleString([], { dateStyle: 'short', timeStyle: 'short' })
    : 'Disconnected'
  byId('disconnect').hidden = !expiresAt
  byId('dashboard').textContent = expiresAt ? 'Open dashboard' : 'Open ApplyTrack'
}

function showMatches(matches) {
  const container = byId('matches')
  container.replaceChildren()
  separate = undefined
  container.hidden = !matches
  byId('save').textContent = draft?.pending ? 'Retry save' : 'Save application'
  if (!matches) return
  const heading = document.createElement('p')
  heading.textContent = matches.confirmed.length ? 'This posting is already saved.' : 'Possible matches. Review before saving separately.'
  container.append(heading)
  for (const item of [...matches.confirmed, ...matches.possible]) {
    const entry = document.createElement('article')
    const name = document.createElement('strong')
    name.textContent = item.title + ' · ' + item.company
    const reason = document.createElement('p')
    reason.textContent = [...(item.reasons || []), statuses[item.status], item.location,
      item.archived && 'Archived. Open it in ApplyTrack to restore it.'].filter(Boolean).join(' · ')
    const button = document.createElement('button')
    button.type = 'button'
    button.textContent = 'Open existing application'
    button.addEventListener('click', () => run(() => send('application', { id: item.id })))
    entry.append(name, reason, button)
    container.append(entry)
  }
  if (matches.confirmed.length) {
    const helper = document.createElement('p')
    helper.textContent = 'For a deliberate repost, use ApplyTrack’s application form.'
    container.append(helper)
    byId('save').disabled = true
  } else {
    separate = matches.possible.map(item => item.id).join(',')
    byId('save').textContent = 'Save separately'
  }
}

function showReview(next) {
  draft = next
  job.reset()
  for (const [name, value] of Object.entries({ ...draft.fields, ...draft.fields.salary })) {
    const input = job.elements.namedItem(name)
    if (input) input.value = value ?? ''
  }
  const source = draft.context.url ? new URL(draft.context.url).hostname : ''
  byId('extraction').textContent = [source, ...draft.warnings].filter(Boolean).join(' · ')
  byId('salary-text').textContent = draft.salaryText
  byId('salary-text').hidden = !draft.salaryText
  showMatches(draft.matches)
  showAI()
  view('review')
}

const sourceLabels = { page: 'From page', ai: 'From AI search', both: 'Sources agree', manual: 'Manually entered' }
const fieldLabels = { company: 'Company', title: 'Job title', location: 'Location', description: 'Description',
  employmentType: 'Employment type', workMode: 'Work mode', salary: 'Salary', postingUrl: 'Posting URL',
  source: 'Source', externalPostingId: 'Posting ID' }

function showAI() {
  clearTimeout(pollTimer)
  const search = draft?.aiSearch
  const pending = search?.state === 'pending'
  const progress = byId('ai-progress')
  progress.textContent = pending ? 'Searching for this job and verifying sources…'
    : [...(search?.warnings ?? []), search?.cached ? 'From a recent search.' : ''].filter(Boolean).join(' ')
  progress.hidden = !progress.textContent
  byId('cancel-ai').hidden = !pending
  byId('search-ai').textContent = search?.state === 'done' ? 'Refresh AI search' : 'Search with AI'
  byId('ai-enabled').checked = preferences.enabled
  byId('extraction-mode').value = preferences.mode
  byId('ai-availability').textContent = !capability?.available ? 'AI search is unavailable on this server.'
    : !capability.scoped ? 'Reconnect the extension to enable AI search.' : ''
  const sources = byId('ai-sources')
  const conflicts = byId('ai-conflicts')
  sources.replaceChildren()
  conflicts.replaceChildren()
  for (const source of search?.sources ?? []) {
    const link = document.createElement('a')
    link.href = source.url
    link.target = '_blank'
    link.rel = 'noopener noreferrer'
    link.textContent = source.title + ' · ' + new URL(source.url).hostname
    sources.append(link)
  }
  for (const [field, value] of Object.entries(draft?.conflicts ?? {})) {
    if (draft.fieldSources?.[field] === 'manual') continue
    const row = document.createElement('p')
    const display = typeof value === 'object' ? [value.currency, value.min, value.max, value.period].filter(item => item != null).join(' ')
      : (employmentTypes[value] ?? workModes[value] ?? value)
    row.textContent = 'Different ' + fieldLabels[field].toLowerCase() + ' from AI search: ' + display
    const use = document.createElement('button')
    use.type = 'button'
    use.textContent = 'Use AI ' + fieldLabels[field].toLowerCase()
    use.addEventListener('click', () => run(async () => {
      const nextFields = { ...draft.fields, [field]: value }
      await send('draft', { fields: nextFields })
      showReview({ ...draft, fields: nextFields, matches: null, fieldSources: { ...draft.fieldSources, [field]: 'manual' } })
    }))
    conflicts.append(row, use)
  }
  byId('ai-evidence').hidden = !(sources.childElementCount || conflicts.childElementCount)
  for (const marker of job.querySelectorAll('.field-source')) marker.remove()
  if (preferences.enabled || search) {
    for (const [field, source] of Object.entries(draft?.fieldSources ?? {})) {
      const label = job.elements.namedItem(field === 'salary' ? 'currency' : field)?.closest('label')
      if (!label || !sourceLabels[source]) continue
      const marker = document.createElement('small')
      marker.className = 'field-source muted'
      marker.textContent = sourceLabels[source]
      label.append(marker)
    }
  }
  if (pending) pollTimer = setTimeout(pollSearch, 450)
}

async function pollSearch() {
  if (busy) {
    pollTimer = setTimeout(pollSearch, 450)
    return
  }
  try {
    const info = await send('aiDraft')
    if (!info.connected) await run(initialize)
    else if (info.draft?.aiSearch?.state !== 'pending') {
      if (info.draft) showReview(info.draft)
      updateControls()
    } else pollTimer = setTimeout(pollSearch, 450)
  } catch {
    notice('Could not read search progress. Reopen the popup to check your draft.', true)
  }
}

function showSaved(saved) {
  savedId = saved.id
  byId('saved-name').textContent = saved.title + ' · ' + saved.company
  view('complete')
}

function fields() {
  const { min, max, currency, period, ...rest } = Object.fromEntries(new FormData(job))
  return {
    ...rest, employmentType: rest.employmentType || null, workMode: rest.workMode || null,
    appliedOn: rest.appliedOn || null, externalPostingId: rest.externalPostingId.trim() || null,
    salary: min || max || currency || period ? {
      min: min ? Number(min) : null, max: max ? Number(max) : null, currency, period,
    } : null,
  }
}

let busy = false
async function run(action) {
  if (busy) return
  busy = true
  updateControls()
  try {
    await action()
  } catch (error) {
    notice(error.message, true)
  } finally {
    busy = false
    updateControls()
  }
}

function updateControls() {
  const searching = draft?.aiSearch?.state === 'pending'
  byId('save').disabled = busy || searching || Boolean(draft?.matches?.confirmed?.length)
  byId('extract').disabled = busy || searching || Boolean(draft?.pending)
  byId('page-extract').disabled = byId('extract').disabled
  byId('search-ai').hidden = !preferences.enabled
  byId('search-ai').disabled = byId('extract').disabled || !capability?.available || !capability?.scoped
  byId('ai-enabled').disabled = busy || (!preferences.enabled && (!capability?.available || !capability?.scoped))
  byId('extraction-mode').disabled = busy || searching || !preferences.enabled
  byId('cancel-ai').disabled = busy
  for (const input of job.querySelectorAll('input,select,textarea')) input.disabled = busy || Boolean(draft?.pending)
  for (const selector of ['#pair-form button', '#disconnect', '#new-job']) document.querySelector(selector).disabled = busy
}

async function detect(pageOnly = false) {
  byId('approve-url').hidden = true
  notice('Extracting job information…')
  showReview(await send('detect', { pageOnly }))
  notice('')
}

async function initialize() {
  const info = await send('status')
  preferences = info.aiPreferences ?? { enabled: false, mode: 'page' }
  capability = info.capability
  showConnection(info.expiresAt)
  if (!info.expiresAt) {
    clearTimeout(pollTimer)
    view('pair')
  }
  else if (info.refresh) await detect()
  else if (info.saved) showSaved(info.saved)
  else if (info.draft) showReview(info.draft)
  else await detect()
  if (info.warning) notice(info.warning, true)
}

job.addEventListener('input', () => {
  if (!draft || busy || draft.pending) return
  const nextFields = fields()
  const fieldSources = { ...draft.fieldSources }
  for (const field of changedFields(draft.fields, nextFields)) fieldSources[field] = 'manual'
  draft = { ...draft, fields: nextFields, fieldSources, matches: null }
  showMatches(null)
  showAI()
  updateControls()
  send('draft', { fields: draft.fields }).catch(error => notice(error.message, true))
})
job.addEventListener('invalid', event => {
  const details = event.target.closest('details')
  if (details) details.open = true
}, true)
job.addEventListener('submit', event => {
  event.preventDefault()
  const reviewed = draft.pending?.fields ?? fields()
  run(async () => {
    notice('Checking and saving…')
    try {
      const result = await send('save', { fields: reviewed, separate })
      if (result.matches) {
        draft.matches = result.matches
        showMatches(result.matches)
      } else if (result.saved) {
        draft = null
        showSaved(result.saved)
      }
      notice('')
    } catch (error) {
      const info = await send('status')
      if (info.draft) showReview(info.draft)
      showConnection(info.expiresAt)
      if (!info.expiresAt) view('pair')
      throw error
    }
  })
})
byId('pair-form').addEventListener('submit', event => {
  event.preventDefault()
  const form = event.currentTarget
  const token = form.elements.namedItem('token').value.trim()
  const button = form.querySelector('button')
  run(async () => {
    button.textContent = 'Connecting…'
    notice('')
    try {
      await send('pair', { token })
      form.reset()
      await initialize()
    } finally {
      button.textContent = 'Connect'
    }
  })
})
byId('disconnect').addEventListener('click', () => run(async () => {
  const result = await send('disconnect')
  draft = null
  clearTimeout(pollTimer)
  savedId = null
  job.reset()
  showConnection()
  view('pair')
  notice(result.warning, Boolean(result.warning))
}))
byId('dashboard').addEventListener('click', () => run(() => send('dashboard')))
byId('security').addEventListener('click', () => run(() => send('security')))
byId('extract').addEventListener('click', () => run(() => detect()))
byId('page-extract').addEventListener('click', () => run(() => detect(true)))
byId('new-job').addEventListener('click', () => run(() => detect()))
byId('open-saved').addEventListener('click', () => run(() => send('application', { id: savedId })))
byId('ai-enabled').addEventListener('change', event => {
  const enabled = event.currentTarget.checked
  run(async () => {
    preferences = await send('aiSettings', { enabled, mode: enabled ? 'hybrid' : 'page' })
    if (!enabled) {
      byId('approve-url').hidden = true
      const info = await send('aiDraft')
      if (info.draft) showReview(info.draft)
    }
    showAI()
  })
})
byId('extraction-mode').addEventListener('change', event => {
  const mode = event.currentTarget.value
  run(async () => {
    preferences = await send('aiSettings', { enabled: true, mode })
    showAI()
  })
})
async function startAI(genericApproved = false) {
  notice('')
  const preview = await send('previewAI')
  if (preview.generic && !genericApproved) {
    byId('public-url').textContent = preview.url
    byId('approve-url').hidden = false
    return
  }
  if (preview.generic && byId('public-url').textContent !== preview.url) throw new Error('The public job URL changed. Review it again.')
  byId('approve-url').hidden = true
  showReview(await send('startAI', { genericApproved, refresh: draft.aiSearch?.state === 'done' }))
}
byId('search-ai').addEventListener('click', () => run(() => startAI()))
byId('confirm-url').addEventListener('click', () => run(() => startAI(true)))
byId('cancel-ai').addEventListener('click', () => run(async () => showReview(await send('cancelAI'))))
run(initialize)
