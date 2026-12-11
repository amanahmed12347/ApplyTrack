const slug = '[a-z0-9][a-z0-9_-]{0,159}'
const uuid = '[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}'

export function publicJob(value, genericApproved = false) {
  if (typeof value !== 'string' || value.length > 2048 || !/^https?:\/\//i.test(value)) return null
  let url
  try { url = new URL(value) } catch { return null }
  const host = url.hostname
  const path = url.pathname
  if (url.username || url.password || url.port || !/^(?:[a-z0-9-]+\.)+[a-z]{2,}$/i.test(host) ||
      /(?:^|\.)(?:localhost|local|internal|lan|test|onion|invalid|home|corp|example)$/i.test(host)) return null
  const result = (platform, id, normalizedJobUrl, identity = normalizedJobUrl) =>
    ({ platform, externalJobId: id, normalizedJobUrl, identity })

  if (/(^|\.)linkedin\.com$/.test(host)) {
    const id = /^\/jobs\/view\/(?:[^/]*-)?(\d{1,20})\/?$/i.exec(path)?.[1] ||
      (/^\/jobs\/(?!view(?:\/|$))/i.test(path) && url.searchParams.get('currentJobId'))
    if (!/^\d{1,20}$/.test(id || '')) return null
    return result('LinkedIn', id, 'https://www.linkedin.com/jobs/view/' + id + '/')
  }
  if (/(^|\.)indeed\.(?:com|co\.uk|co\.in|ca|de|fr|com\.au)$/.test(host)) {
    const id = (url.searchParams.get('jk') || url.searchParams.get('vjk') || '').toLowerCase()
    if (!/^[a-f0-9]{16}$/.test(id)) return null
    return result('Indeed', id, 'https://' + host + '/viewjob?jk=' + id, 'indeed:' + id)
  }
  if (/^jobs(?:\.eu)?\.lever\.co$/.test(host) || host === 'jobs.ashbyhq.com') {
    const match = new RegExp('^/(' + slug + ')/(' + uuid + ')(?:/apply)?/?$', 'i').exec(path)
    if (!match) return null
    const platform = host.includes('lever.co') ? 'Lever' : 'Ashby'
    return { ...result(platform, match[2].toLowerCase(), 'https://' + host + '/' + match[1] + '/' + match[2].toLowerCase()),
      companySlug: match[1] }
  }
  if (/^(?:job-boards(?:\.eu)?|boards)\.greenhouse\.io$/.test(host)) {
    const match = new RegExp('^/(' + slug + ')/jobs/(\\d{1,20})(?:/apply)?/?$', 'i').exec(path)
    const company = match?.[1] ?? (path === '/embed/job_app' ? url.searchParams.get('for') : null)
    const id = match?.[2] ?? (path === '/embed/job_app' ? url.searchParams.get('token') : null)
    if (!new RegExp('^' + slug + '$', 'i').test(company || '') || !/^\d{1,20}$/.test(id || '')) return null
    const region = host.includes('.eu.') ? 'job-boards.eu' : 'job-boards'
    return { ...result('Greenhouse', id, 'https://' + region + '.greenhouse.io/' + company + '/jobs/' + id), companySlug: company }
  }
  if (/(^|\.)naukri\.com$/.test(host)) {
    const match = /^\/(job-listings-[a-z0-9-]+-(\d{6,20}))\/?$/i.exec(path)
    return match ? result('Naukri', match[2], 'https://www.naukri.com/' + match[1], 'naukri:' + match[2]) : null
  }
  if (/(^|\.)myworkdayjobs\.com$/.test(host)) {
    const match = /^((?:\/[a-z0-9_-]{1,80}){0,4}\/job(?:\/[a-z0-9_-]{1,160}){1,3}_(R[A-Z0-9-]{1,50}))(?:\/apply(?:\/(?:useMyLastApplication|autofillWithResume|applyManually))?)?\/?$/i.exec(path)
    return match ? result('Workday', match[2], 'https://' + host + match[1], 'workday:' + host + ':' + match[2].toLowerCase()) : null
  }
  if (!genericApproved || /^#!?\//.test(url.hash) ||
      !/^\/(?:[a-z0-9_-]{1,120}\/){0,4}(?:jobs?|careers?|positions|vacancies)(?:\/[a-z0-9_-]{1,160})?\/?$/i.test(path) ||
      /(?:^|\/)(?:account|application[s]?|candidate[s]?|profile|private|login|session|token|apply)(?:\/|$)/i.test(path)) return null
  const publicParams = new URLSearchParams()
  for (const [key, id] of url.searchParams) {
    if (/^(?:job_?id|posting_?id|gh_jid|req_?id|vacancy_?id)$/i.test(key) && /^[0-9]{1,20}$/.test(id) && !publicParams.has(key)) {
      publicParams.set(key, id)
    } else if (!/^(?:utm_[a-z_]+|gclid|fbclid|trackingId|ref|source|token|session|email)$/i.test(key)) return null
  }
  const pathname = path.replace(/\/$/, '')
  if (!publicParams.size && /\/(?:jobs?|careers?|positions|vacancies)$/i.test(pathname)) return null
  publicParams.sort()
  return result('Company site', null, url.protocol + '//' + host + pathname + (publicParams.size ? '?' + publicParams : ''))
}
