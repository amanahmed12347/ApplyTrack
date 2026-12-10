import { useEffect } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useOutletContext } from 'react-router'
import { authKey, errorCode, read, setSession, write } from '../api.js'

export const preferencesPath = '/users/me/settings/notifications'
export const inboxPath = '/workspace/notifications'
export const eventPath = id => '/workspace/interviews/' + id

function usePrivateAccess() {
  // The bell is rendered by the workspace layout before outlet context is available.
  const client = useQueryClient()
  return { client, user: client.getQueryData(authKey)?.user }
}

export function useScheduleQuery(path, options = {}) {
  const { client, user } = usePrivateAccess()
  const id = user?.id
  const query = useQuery({
    queryKey: ['applications', id, 'scheduling', path],
    queryFn: ({ signal }) => read(path, signal),
    enabled: Boolean(id),
    ...options,
  })
  const expired = errorCode(query.error) === 'SIGN_IN_REQUIRED'
  useEffect(() => {
    if (expired && client.getQueryData(authKey)?.user.id === id) void setSession(client, null)
  }, [expired, client, id])
  return query
}

export function useScheduleWrite(onSuccess) {
  const { client, user } = usePrivateAccess()
  return useMutation({
    gcTime: 0,
    mutationFn: ({ path, method, data, version, key, onUploadProgress }) => write(method, path, data, {
      ...(version && { 'If-Match': String(version) }),
      ...(key && { 'Idempotency-Key': key }),
    }, { onUploadProgress }),
    onSuccess: async (result, variables) => {
      if (client.getQueryData(authKey)?.user.id !== user.id) return
      if (variables.path === preferencesPath) await client.invalidateQueries({ queryKey: authKey })
      await client.invalidateQueries({ queryKey: ['applications', user.id] })
      if (client.getQueryData(authKey)?.user.id === user.id) onSuccess?.(result, variables)
    },
    onError: error => {
      if (errorCode(error) === 'SIGN_IN_REQUIRED' && client.getQueryData(authKey)?.user.id === user.id) {
        return setSession(client, null)
      }
    },
  })
}

export const eventKinds = { interview: 'Interview', assessment: 'Assessment', custom: 'Custom reminder', follow_up: 'Follow-up' }
export const eventStates = {
  scheduled: 'Scheduled', completed: 'Completed', cancelled: 'Cancelled', no_show: 'No-show',
  pending: 'Pending', processing: 'Processing', sent: 'Delivered', expired: 'Expired', failed: 'Delivery failed',
}

export function useDisplayZone() {
  const { user } = useOutletContext()
  return user.settings.timeZone || 'UTC'
}

export function scheduleTime(value, timeZone) {
  return new Intl.DateTimeFormat(undefined, {
    timeZone, year: 'numeric', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZoneName: 'short',
  }).format(new Date(value))
}

export function localInput(value, timeZone) {
  if (!value) return ''
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
    second: '2-digit', hourCycle: 'h23',
  }).formatToParts(new Date(value))
  const date = Object.fromEntries(parts.map(({ type, value: part }) => [type, part]))
  return date.year + '-' + date.month + '-' + date.day + 'T' + date.hour + ':' + date.minute + ':' + date.second
}

export function parseOffsets(value) {
  return value.trim() ? value.split(',').map(item => Number(item.trim())) : []
}
