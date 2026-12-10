import { useEffect } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useOutletContext } from 'react-router'
import { authKey, errorCode, read, setSession, write } from '../api.js'

export const applicationsPath = '/workspace/applications'
const apiPath = '/applications'
export const detailPath = id => applicationsPath + '/' + id

export function useApplicationQuery(parts, path) {
  const { user } = useOutletContext()
  const client = useQueryClient()
  const query = useQuery({
    queryKey: ['applications', user.id, ...parts],
    queryFn: ({ signal }) => read(apiPath + path, signal),
  })
  const expired = errorCode(query.error) === 'SIGN_IN_REQUIRED'
  useEffect(() => {
    if (expired && client.getQueryData(authKey)?.user.id === user.id) void setSession(client, null)
  }, [expired, client, user.id])
  return query
}

export function useApplicationWrite(onSuccess) {
  const client = useQueryClient()
  const { user } = useOutletContext()
  return useMutation({
    gcTime: 0,
    mutationFn: ({ method, path = '', data, version, key }) => write(method, apiPath + path, data, {
      ...(version && { 'If-Match': String(version) }),
      ...(key && { 'Idempotency-Key': key }),
    }),
    onSuccess: async (result, variables) => {
      if (client.getQueryData(authKey)?.user.id !== user.id) return
      const root = ['applications', user.id]
      if (variables.method === 'DELETE') {
        const id = variables.path.slice(1)
        client.removeQueries({ queryKey: [...root, 'detail', id] })
      } else if (result.data?.id) {
        client.setQueryData([...root, 'detail', result.data.id], result)
      }
      await client.invalidateQueries({ queryKey: root })
      if (client.getQueryData(authKey)?.user.id === user.id) await onSuccess?.(result, variables)
    },
    onError: error => {
      if (errorCode(error) === 'SIGN_IN_REQUIRED' && client.getQueryData(authKey)?.user.id === user.id) {
        return setSession(client, null)
      }
    },
  })
}
