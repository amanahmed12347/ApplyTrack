import { statuses, employmentTypes, workModes, salaryPeriods } from './fields.js'

const byId = id => document.getElementById(id)
const job = byId('job')
let draft
let separate
let savedId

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
  view('review')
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
  byId('save').disabled = busy || Boolean(draft?.matches?.confirmed?.length)
  byId('extract').disabled = busy || Boolean(draft?.pending)
  for (const input of job.querySelectorAll('input,select,textarea')) input.disabled = busy || Boolean(draft?.pending)
  for (const selector of ['#pair-form button', '#disconnect', '#new-job']) document.querySelector(selector).disabled = busy
}

async function detect() {
  notice('Extracting job information…')
  showReview(await send('detect'))
  notice('')
}

async function initialize() {
  const info = await send('status')
  showConnection(info.expiresAt)
  if (!info.expiresAt) view('pair')
  else if (info.refresh) await detect()
  else if (info.saved) showSaved(info.saved)
  else if (info.draft) showReview(info.draft)
  else await detect()
  if (info.warning) notice(info.warning, true)
}

job.addEventListener('input', () => {
  if (!draft || busy || draft.pending) return
  draft = { ...draft, fields: fields(), matches: null }
  showMatches(null)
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
  savedId = null
  job.reset()
  showConnection()
  view('pair')
  notice(result.warning, Boolean(result.warning))
}))
byId('dashboard').addEventListener('click', () => run(() => send('dashboard')))
byId('security').addEventListener('click', () => run(() => send('security')))
byId('extract').addEventListener('click', () => run(detect))
byId('new-job').addEventListener('click', () => run(detect))
byId('open-saved').addEventListener('click', () => run(() => send('application', { id: savedId })))
run(initialize)
