import { Application } from './models.js'
import { identityKeys, normalize } from './identity.js'
import { HttpError } from '../http.js'

const projection = '_id company title location status archivedAt version identityKeys postingKeys'
const trusted = key => /^(linkedin|indeed):/.test(key)
const baseKeys = row => row.postingKeys?.length ? row.postingKeys : row.identityKeys
export const hasSharedIdentity = (row, keys) => baseKeys(row)?.some(key => keys.includes(key)) ?? false

export function duplicateFilter(ownerId, keys, exclude) {
  return {
    ownerId, deletedAt: null, ...(exclude && { _id: { $ne: exclude } }),
    $or: [{ identityKeys: { $in: keys } }, { 'postingKeys.0': { $exists: true }, postingKeys: { $in: keys } }],
  }
}

export async function confirmedMatch(ownerId, keys, { exclude, session } = {}) {
  if (!keys.length) return null
  return Application.findOne(duplicateFilter(ownerId, keys, exclude)).select(projection)
    .sort({ createdAt: -1, _id: -1 }).session(session ?? null).lean()
}

export const confirmedConflict = match => new HttpError(409, 'DUPLICATE_APPLICATION', 'This posting is already saved.', undefined,
  match ? { applicationId: String(match._id), archived: Boolean(match.archivedAt) } : undefined)

function candidate(row, reasons) {
  return {
    id: String(row._id), company: row.company, title: row.title, location: row.location, status: row.status,
    archived: Boolean(row.archivedAt), version: row.version, reasons,
  }
}

export async function checkDuplicates(ownerId, data) {
  const exclude = data.excludeApplicationId
  const edited = exclude && await Application.findOne({ _id: exclude, ownerId, deletedAt: null }).select('identityKeys postingKeys').lean()
  if (exclude && !edited) {
    throw new HttpError(404, 'APPLICATION_NOT_FOUND', 'This application is unavailable.')
  }
  const keys = identityKeys(data.postingUrl)
  const newKeys = edited ? keys.filter(key => !hasSharedIdentity(edited, [key])) : keys
  const location = normalize(data.location)
  const identity = keys.filter(trusted)
  const scope = { ownerId, deletedAt: null, ...(exclude && { _id: { $ne: exclude } }) }
  const [matches, similar] = await Promise.all([
    newKeys.length ? Application.find(duplicateFilter(ownerId, newKeys, exclude)).select(projection)
      .sort({ createdAt: -1, _id: -1 }).limit(8).maxTimeMS(3000).lean() : [],
    Application.find({
      ...scope, normalizedCompany: normalize(data.company), normalizedTitle: normalize(data.title),
      ...(location && { normalizedLocation: { $in: [null, location] } }),
    }).select(projection).sort({ createdAt: -1, _id: -1 }).limit(24).maxTimeMS(3000).lean(),
  ])
  return {
    confirmed: matches.map(row => candidate(row, [
      baseKeys(row).some(key => trusted(key) && keys.includes(key)) ? 'Same verified job-board posting ID' : 'Same posting link',
    ])),
    possible: similar.filter(row => {
      if (hasSharedIdentity(row, keys)) return false
      const rowIdentity = (baseKeys(row) ?? []).filter(trusted)
      return !identity.some(key => rowIdentity.some(other => other.split(':')[0] === key.split(':')[0]) && !rowIdentity.includes(key))
    }).slice(0, 8).map(row => candidate(row, [
      'Same normalized company and job title',
      location && normalize(row.location) ? 'Same location' : 'Location is incomplete',
      'A shared posting identity could not be confirmed',
    ])),
  }
}
