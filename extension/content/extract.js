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
  const visible = (root, selector, max) => {
    if (!selector) return ''
    const node = [...root.querySelectorAll(selector)].find(item => item.getClientRects().length && getComputedStyle(item).visibility === 'visible')
    return clean(node?.innerText, max)
  }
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
  const externalPostingId = identify(start)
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
    const candidates = postings()
    const matched = candidates.filter(job => {
      const value = job.url || job.mainEntityOfPage?.['@id'] || job['@id']
      const url = value && safeUrl(value)
      if (!url || url.origin !== start.origin) return false
      if (externalPostingId) return identify(url) === externalPostingId
      return url.pathname === start.pathname && url.search === start.search && routeHash(url) === routeHash(start)
    })
    const listing = Boolean(adapter.selected && !externalPostingId)
    const detail = adapter.pathId && new RegExp(adapter.pathId).test(start.pathname) ||
      adapter.detailParam && start.pathname === adapter.detailPath && externalPostingId
    const sole = candidates.length === 1 && (!adapter.source || detail) &&
      !candidates[0].url && !candidates[0].mainEntityOfPage?.['@id'] && !candidates[0]['@id']
    const job = matched.length === 1 ? matched[0] : sole ? candidates[0] : null
    const panel = adapter.panel && [...document.querySelectorAll(adapter.panel)].find(node => node.getClientRects().length)
    const panelLink = adapter.titleLink && (panel || document).querySelector(adapter.titleLink)
    const panelUrl = panelLink && safeUrl(panelLink.getAttribute('href'))
    const visibleId = panelUrl && identify(panelUrl)
    const mismatched = Boolean(visibleId && externalPostingId && visibleId !== externalPostingId)
    const siteField = (field, max) => !listing && !mismatched && (
      (panel && visible(panel, adapter[field], max)) || visible(document, adapter[field], max)
    )
    const generic = !adapter.source && candidates.length === 0
    const location = [job?.jobLocation].flat().filter(Boolean).map(place => {
      const addr = place.address
      return clean(typeof addr === 'string' ? addr : [addr?.addressLocality, addr?.addressRegion, addr?.addressCountry]
        .filter(value => typeof value === 'string').join(', '), 300)
    }).filter(Boolean).join(' · ')
    const title = (externalPostingId ? siteField('title') || clean(job?.title) : clean(job?.title) || siteField('title')) ||
      (generic ? visible(document, '[itemprop="title"], main h1') || meta('og:title') : '') || ''
    const company = (externalPostingId ? siteField('company') || clean(job?.hiringOrganization?.name)
      : clean(job?.hiringOrganization?.name) || siteField('company')) ||
      (generic ? visible(document, '[itemprop="hiringOrganization"] [itemprop="name"], [data-job-company]') : '') || ''
    const types = { FULL_TIME: 'full_time', PART_TIME: 'part_time', CONTRACTOR: 'contract', CONTRACT: 'contract',
      INTERN: 'internship', INTERNSHIP: 'internship', TEMPORARY: 'temporary' }
    const typeText = siteField('employmentType', 100) || ''
    const type = String([job?.employmentType].flat()[0] ?? typeText).trim().toUpperCase().replace(/[ -]/g, '_')
    const mode = String(job?.jobLocationType ?? (siteField('workMode', 100) || '')).trim().toUpperCase().replace(/[ -]/g, '_')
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
    if (!title || !company) warnings.push('Some job details are missing. You can enter them below.')
    if (candidates.length > 1 && !job) warnings.push('Multiple postings found. Open the individual job page for a more reliable result.')
    if (generic && title) warnings.push('Check the title against the posting. It came from the page heading or metadata.')
    if (salaryText && !salary) warnings.push('Check the salary on the posting. The visible text could not be converted to a currency and pay period.')
    return {
      warnings, salaryText,
      fields: { title, company, source: adapter.source || start.hostname,
        location: clean(location, 300) || siteField('location', 300) || '',
        description: clean(siteField('description', 50000) || htmlText(job?.description)
          || (generic && company ? visible(document, '[itemprop="description"], main article', 50000) : ''), 50000),
        employmentType: types[type] ?? null,
        workMode: { TELECOMMUTE: 'remote', REMOTE: 'remote', HYBRID: 'hybrid', ONSITE: 'on_site', ON_SITE: 'on_site' }[mode] ?? null,
        postingUrl: clean(url.href, 2048), externalPostingId: externalPostingId || null, salary,
      },
      ready: Boolean((job || panel || !adapter.source) && title && company),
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
