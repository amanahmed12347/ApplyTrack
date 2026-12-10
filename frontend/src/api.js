import axios from 'axios'
import { useQuery } from '@tanstack/react-query'

export const api = axios.create({ baseURL: '/api/v1', timeout: 15000 })
export const authKey = ['auth', 'me']

export async function read(path, signal) {
  return (await api.get(path, { signal })).data
}

export async function write(method, path, data) {
  const { data: { token } } = await read('/auth/csrf')
  return (await api.request({ method, url: path, data, headers: { 'X-CSRF-Token': token } })).data
}

export const errorCode = error => error?.response?.data?.error?.code
export const message = error => error?.response?.data?.error?.message ?? 'Could not reach ApplyTrack. Try again.'
export const fieldMessage = (error, name) => error?.response?.data?.error?.fields?.find(field => field.path === name)?.message

export function useSession() {
  return useQuery({
    queryKey: authKey,
    queryFn: async ({ signal }) => {
      try {
        return (await read('/auth/me', signal)).data
      } catch (error) {
        if (error.response?.status === 401) return null
        throw error
      }
    },
  })
}

export async function setSession(client, session) {
  await client.cancelQueries({ queryKey: authKey })
  if (client.getQueryData(authKey)?.user.id !== session?.user.id) {
    client.removeQueries({ queryKey: ['sessions'] })
  }
  client.setQueryData(authKey, session)
}
