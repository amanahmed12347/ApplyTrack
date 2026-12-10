const trackingParameters = new Set([
  'utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content', 'utm_id',
  'utm_source_platform', 'utm_creative_format', 'utm_marketing_tactic', 'gclid', 'fbclid', 'msclkid',
])

export function identityKeys(postingUrl) {
  if (!postingUrl) return []
  const url = new URL(postingUrl)
  const hostname = url.hostname.toLowerCase()
  const linkedin = hostname === 'linkedin.com' || hostname.endsWith('.linkedin.com')
  const indeed = /(^|\.)indeed\.(com|co\.uk|ca|in|de|fr|com\.au)$/.test(hostname)
  const keys = []
  if (linkedin) {
    const direct = url.pathname.match(/^\/jobs\/view\/(?:[^/]*-)?(\d+)\/?$/i)?.[1]
    const selected = /^\/jobs\/(?:search|collections)(?:\/|$)/i.test(url.pathname)
      ? url.searchParams.get('currentJobId') : null
    const id = direct ?? selected
    if (/^\d+$/.test(id ?? '')) keys.push('linkedin:' + id)
    if (!direct) return keys
  }
  if (indeed) {
    const id = url.searchParams.get('jk') ?? url.searchParams.get('vjk')
    if (/^[a-f0-9]{16}$/i.test(id ?? '')) keys.push('indeed:' + id.toLowerCase())
    if (!['/viewjob', '/rc/clk', '/pagead/clk'].includes(url.pathname)) return keys
  }

  // Some job boards put the selected posting in a client-side route.
  if (/^#!?\//.test(url.hash)) return keys
  url.hash = ''
  const original = url.search.slice(1)
  const parameters = original.split('&').filter(part => {
    const key = new URLSearchParams(part).keys().next().value
    return !trackingParameters.has(key?.toLowerCase())
  })
  url.search = parameters.join('&')
  const looksLikeListing = /\/(?:jobs|careers|search|vacancies|openings|open-positions)\/?$/i.test(url.pathname)
  const hasJobParameter = [...url.searchParams].some(([key, value]) =>
    value.trim() && /^(job_?id|posting_?id|vacancy_?id|gh_jid|req_?id)$/i.test(key))
  if ((url.pathname === '/' || looksLikeListing) && !hasJobParameter) return keys
  keys.push('url:' + url.href)
  return keys
}

export const normalize = value => value?.normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase() || null
