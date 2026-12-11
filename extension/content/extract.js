// Runs in an isolated world on the active tab. All helpers are kept inside
// this function because Chrome serializes it for injection.
export async function extract(adapter, expectedUrl, wait = 1400) {
  const clean = (value, max = 200) => typeof value === 'string' ? value.trim().slice(0, max) : ''
  const htmlText = value => {
    const template = document.createElement('template')
    template.innerHTML = clean(value, 100000)
    for (const node of template.content.querySelectorAll('script,style,template,noscript')) node.remove()
    for (const node of template.content.querySelectorAll('p,li,br,div,h2,h3')) node.after('\n')
    return clean(template.content.textContent, 50000)
  }
  const visibleNodes = (root, selector) => root && selector
    ? [...root.querySelectorAll(selector)].filter(item => item.getClientRects().length && getComputedStyle(item).visibility === 'visible')
    : []
  const visible = (root, selector, max) => clean(visibleNodes(root, selector)[0]?.innerText, max)
  const meta = name => clean(document.querySelector('meta[property="' + name + '"]')?.content)
  const start = new URL(expectedUrl)
  const routeHash = url => /^#!?\//.test(url.hash) ? url.hash : ''
  const identify = url => {
    const direct = adapter.pathId && new RegExp(adapter.pathId, 'i').exec(url.pathname)?.[1]
    const selected = !adapter.selectedPath || new RegExp(adapter.selectedPath, 'i').test(url.pathname)
    const detailParam = adapter.detailParam && url.searchParams.get(adapter.detailParam)
    const selectedParam = selected && adapter.selected && url.searchParams.get(adapter.selected)
    const param = url.pathname === adapter.detailPath ? detailParam : selectedParam || detailParam
    return clean(direct || (param && adapter.idPattern && new RegExp(adapter.idPattern, 'i').test(param) ? param : ''))
  }
  const safeUrl = value => {
    try {
      const url = new URL(value, start)
      return /^https?:$/.test(url.protocol) && !url.username && !url.password ? url : null
    } catch {
      return null
    }
  }
  const postings = () => {
    const result = []
    let budget = 300
    function visit(value) {
      if (!value || typeof value !== 'object' || --budget < 0) return
      if (Array.isArray(value)) return value.slice(0, 100).forEach(visit)
      if ([value['@type']].flat().some(type => typeof type === 'string' && /(^|\/)JobPosting$/.test(type))) result.push(value)
      visit(value['@graph'])
      visit(value.mainEntity)
    }
    for (const node of [...document.querySelectorAll('script[type="application/ld+json"]')].slice(0, 30)) {
      if (node.textContent.length > 500000) continue
      let parsed
      try { parsed = JSON.parse(node.textContent) } catch { continue }
      visit(parsed)
    }
    return result
  }
  function salaryFrom(job, raw) {
    const salary = job?.baseSalary
    const value = salary?.value
    const periods = { HOUR: 'hourly', MONTH: 'monthly', YEAR: 'yearly' }
    const period = periods[String(value?.unitText).toUpperCase()]
    if (salary?.currency && period && [value.minValue, value.maxValue, value.value].some(Number.isFinite)) {
      return { currency: clean(salary.currency, 3), period,
        min: value.minValue ?? value.value ?? null, max: value.maxValue ?? null }
    }
    const match = /\b([A-Z]{3})\s*([\d,]+(?:\.\d+)?)(?:\s*[-–]\s*(?:[A-Z]{3}\s*)?([\d,]+(?:\.\d+)?))?\s*(?:\/|per\s+|a\s+)(hour|month|year)\b/i.exec(raw)
    if (match) return { currency: match[1].toUpperCase(), min: Number(match[2].replaceAll(',', '')),
      max: match[3] ? Number(match[3].replaceAll(',', '')) : null, period: periods[match[4].toUpperCase()] }
    return null
  }
  function read() {
    const direct = Boolean(adapter.pathId && new RegExp(adapter.pathId, 'i').test(start.pathname) ||
      adapter.detailParam && start.pathname === adapter.detailPath && identify(start))
    const linkedInListing = Boolean(adapter.card && !direct)
    const boardId = link => {
      const url = link && safeUrl(link.getAttribute('href'))
      return url && (url.origin === start.origin || (adapter.card && /(^|\.)linkedin\.com$/i.test(url.hostname)))
        ? identify(url) : ''
    }
    const cardId = card => {
      const id = card.getAttribute('data-occludable-job-id') || card.getAttribute('data-job-id')
      return /^\d+$/.test(id ?? '') ? id : boardId(card.querySelector('a[href*="/jobs/view/"], a[href*="currentJobId="]'))
    }
    const cards = linkedInListing ? visibleNodes(document, adapter.card) : []
    const activeCards = cards.filter(card => card.matches('[aria-current="true"], [aria-current="page"], [aria-selected="true"], .jobs-search-results__list-item--active, .job-card-container--active') ||
      card.querySelector('[aria-current="true"], [aria-current="page"], [aria-selected="true"]'))
    const selectedIds = [...new Set(activeCards.map(cardId).filter(Boolean))]
    const externalPostingId = identify(start) || (selectedIds.length === 1 ? selectedIds[0] : '')
    const selectedCard = cards.find(card => externalPostingId && cardId(card) === externalPostingId)
    const candidates = postings()
    const matched = candidates.filter(job => {
      const value = job.url || job.mainEntityOfPage?.['@id'] || job['@id']
      const url = value && safeUrl(value)
      if (!url || (url.origin !== start.origin && !(adapter.card && /(^|\.)linkedin\.com$/i.test(url.hostname)))) return false
      if (externalPostingId) return identify(url) === externalPostingId
      return url.pathname === start.pathname && url.search === start.search && routeHash(url) === routeHash(start)
    })
    const listing = Boolean(adapter.selected && !externalPostingId)
    const sole = candidates.length === 1 && (!adapter.source || direct) &&
      !candidates[0].url && !candidates[0].mainEntityOfPage?.['@id'] && !candidates[0]['@id']
    const job = matched.length === 1 ? matched[0] : sole ? candidates[0] : null
    const panels = visibleNodes(document, adapter.panel)
    const panelId = panel => boardId(visibleNodes(panel, adapter.titleLink)[0]) || (adapter.card && (
      panel?.getAttribute('data-job-id') ||
      visibleNodes(panel, '[data-job-id]').find(node => !node.closest(adapter.card))?.getAttribute('data-job-id')
    ))
    let panel = linkedInListing ? panels.find(item => externalPostingId && panelId(item) === externalPostingId) : panels[0]
    if (linkedInListing && (!panel || !visible(panel, adapter.description)) && externalPostingId) {
      const heading = visibleNodes(document, 'h1, h2, [role="heading"]').find(node =>
        !node.closest(adapter.card) && boardId(node.querySelector('a[href]')) === externalPostingId)
      for (let root = heading?.parentElement, depth = 0; root && depth < 7; root = root.parentElement, depth++) {
        if (root.querySelector(adapter.card)) break
        if (visible(root, adapter.company)) {
          if (!panel) panel = root
          if (visible(root, adapter.description)) {
            panel = root
            break
          }
        }
      }
    }
    const visibleId = panelId(panel || panels[0] || document.documentElement)
    const mismatched = Boolean(visibleId && externalPostingId && visibleId !== externalPostingId)
    const siteField = (field, max) => !listing && !mismatched && (
      visible(panel, adapter[field], max) || (!linkedInListing && visible(document, adapter[field], max))
    )
    const generic = !adapter.source && candidates.length === 0
    const location = [job?.jobLocation].flat().filter(Boolean).map(place => {
      const addr = place.address
      return clean(typeof addr === 'string' ? addr : [addr?.addressLocality, addr?.addressRegion, addr?.addressCountry]
        .filter(value => typeof value === 'string').join(', '), 300)
    }).filter(Boolean).join(' · ')
    const title = (externalPostingId ? siteField('title') || clean(job?.title) : clean(job?.title) || siteField('title')) ||
      visible(selectedCard, adapter.cardTitle) ||
      (generic ? visible(document, '[itemprop="title"], main h1') || meta('og:title') : '') || ''
    const company = (externalPostingId ? siteField('company') || clean(job?.hiringOrganization?.name)
      : clean(job?.hiringOrganization?.name) || siteField('company')) ||
      visible(selectedCard, adapter.cardCompany) ||
      (generic ? visible(document, '[itemprop="hiringOrganization"] [itemprop="name"], [data-job-company]') : '') || ''
    const types = { FULL_TIME: 'full_time', PART_TIME: 'part_time', CONTRACTOR: 'contract', CONTRACT: 'contract',
      INTERN: 'internship', INTERNSHIP: 'internship', TEMPORARY: 'temporary' }
    const preferences = visibleNodes(!mismatched && (panel || (!linkedInListing && document)), adapter.preferences)
      .map(node => clean(node.innerText, 100).toUpperCase().replace(/[ -]/g, '_'))
    const modes = { TELECOMMUTE: 'remote', REMOTE: 'remote', HYBRID: 'hybrid', ONSITE: 'on_site', ON_SITE: 'on_site' }
    const guestType = adapter.card && direct && !mismatched && visibleNodes(document, '.description__job-criteria-item')
      .find(node => visible(node, 'h3') === 'Employment type')
    const typeText = siteField('employmentType', 100) || preferences.find(value => Object.hasOwn(types, value)) ||
      visible(guestType, '.description__job-criteria-text', 100) || ''
    const type = String([job?.employmentType].flat()[0] ?? typeText).trim().toUpperCase().replace(/[ -]/g, '_')
    const description = clean(siteField('description', 50000) || htmlText(job?.description)
      || (generic && company ? visible(document, '[itemprop="description"], main article', 50000) : ''), 50000)
    const describedMode = adapter.card && description.match(/^\s*(Remote|Hybrid|On-site)(?=\s*(?:\([^\n)]*\))?\s*(?:\||$))/im)?.[1]
    const cardLocation = visible(selectedCard, adapter.cardLocation, 300)
    const cardMode = /\((Remote|Hybrid|On-site)\)\s*$/i.exec(cardLocation)
    const mode = String(job?.jobLocationType ?? (siteField('workMode', 100) ||
      preferences.find(value => Object.hasOwn(modes, value)) || cardMode?.[1] || describedMode || '')).trim().toUpperCase().replace(/[ -]/g, '_')
    const salaryText = siteField('salary', 300) || ''
    const salary = salaryFrom(job, salaryText)
    const url = new URL(start)
    url.hash = routeHash(start)
    if (externalPostingId && adapter.detailPath) {
      url.pathname = adapter.detailParam ? adapter.detailPath : adapter.detailPath + externalPostingId + '/'
      url.search = adapter.detailParam ? '?' + new URLSearchParams({ [adapter.detailParam]: externalPostingId }) : ''
    }
    const warnings = []
    if (job) warnings.push('Some fields came from the posting’s structured data. Check them against the page.')
    if (mismatched && !job) warnings.push('The page still shows a different posting. Re-extract after the selected job loads.')
    if (linkedInListing && !externalPostingId) warnings.push('Selected job could not be identified. Select a job or open its individual posting.')
    else if (linkedInListing && !panel && !job) warnings.push('The selected job details may still be loading. Try Re-extract for more fields.')
    const jobLocation = clean(location, 300) || siteField('location', 300) ||
      (cardMode ? cardLocation.slice(0, cardMode.index).trim() : cardLocation)
    const missing = [['job title', title], ['company', company], ['location', jobLocation], ['job description', description]]
      .filter(([, value]) => !value).map(([label]) => label)
    if (adapter.card && (title || company)) {
      if (!modes[mode]) missing.push('work mode')
      if (!types[type]) missing.push('employment type')
      if (!salary && !salaryText) missing.push('salary')
    }
    if (missing.length) warnings.push('Unavailable: ' + missing.join(', ') + '. You can enter them below.')
    else warnings.push('Job information extracted.')
    if (candidates.length > 1 && !job) warnings.push('Multiple postings found. Open the individual job page for a more reliable result.')
    if (generic && title) warnings.push('Check the title against the posting. It came from the page heading or metadata.')
    if (salaryText && !salary) warnings.push('Check the salary on the posting. The visible text could not be converted to a currency and pay period.')
    return {
      warnings, salaryText,
      fields: { title, company, source: adapter.source || start.hostname,
        location: jobLocation, description,
        employmentType: types[type] ?? null,
        workMode: modes[mode] ?? null,
        postingUrl: clean(url.href, 2048), externalPostingId: externalPostingId || null, salary,
      },
      ready: Boolean((job || panel || !adapter.source) && title && company && (!linkedInListing || description)),
    }
  }
  let result
  const deadline = Date.now() + wait
  if (location.href !== expectedUrl) return null
  result = read()
  while (!result.ready && Date.now() < deadline) {
    await new Promise(resolve => setTimeout(resolve, 125))
    if (location.href !== expectedUrl) return null
    result = read()
  }
  return result
}
