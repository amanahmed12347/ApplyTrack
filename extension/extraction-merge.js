export const jobDetails = ['company', 'title', 'location', 'employmentType', 'workMode', 'salary', 'description']
const hasValue = value => value !== undefined && value !== null && value !== ''
const comparable = value => typeof value === 'string' ? value.trim().toLowerCase() : JSON.stringify(value ?? null)

export function changedFields(previous, next) {
  return [...new Set([...Object.keys(previous), ...Object.keys(next)])]
    .filter(key => JSON.stringify(previous[key] || null) !== JSON.stringify(next[key] || null))
}

export function mergeSearch(draft, result, identity) {
  const fields = { ...draft.fields }
  const fieldSources = { ...draft.fieldSources }
  const edits = new Set(draft.editedFields ?? (draft.edited ? Object.keys(fields) : []))
  const conflicts = {}
  if (result.matchStatus === 'exact_match' && result.identity === identity) {
    for (const field of [...jobDetails, 'postingUrl', 'externalPostingId', 'source']) {
      const found = { postingUrl: result.normalizedJobUrl, externalPostingId: result.externalJobId, source: result.platform }
      const value = found[field] ?? result.job[field]
      if (!hasValue(value) || edits.has(field)) continue
      if (!hasValue(fields[field]) || fieldSources[field] === 'ai') {
        fields[field] = value
        fieldSources[field] = 'ai'
      } else if (comparable(fields[field]) === comparable(value)) {
        fieldSources[field] = 'both'
      } else if (jobDetails.includes(field)) {
        conflicts[field] = value
      }
    }
  }
  return { ...draft, fields, fieldSources, conflicts, matches: null,
    aiSearch: { state: 'done', warnings: result.warnings, sources: result.sources, cached: result.cached } }
}

export function needsSearch(draft) {
  return ['company', 'title', 'location', 'description'].some(key => !hasValue(draft.fields[key]))
}
