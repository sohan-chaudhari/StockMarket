import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import client from '../api/client'

export async function apiGet(path, params) {
  const { data } = await client.get(path, { params })
  return data
}

export async function apiPost(path, body) {
  const { data } = await client.post(path, body)
  return data
}

export function useApiQuery(key, path, params, opts = {}) {
  const queryKey = Array.isArray(key) ? key : [key]
  return useQuery({
    queryKey,
    queryFn: () => apiGet(path, params),
    ...opts,
  })
}

export function useApiMutation(mutationFn, opts = {}) {
  const queryClient = useQueryClient()
  const { invalidateKeys, onSuccess, ...rest } = opts

  return useMutation({
    mutationFn,
    onSuccess: (data, variables, context) => {
      if (invalidateKeys) {
        const keys = Array.isArray(invalidateKeys[0]) ? invalidateKeys : [invalidateKeys]
        for (const key of keys) {
          queryClient.invalidateQueries({ queryKey: Array.isArray(key) ? key : [key] })
        }
      }
      return onSuccess?.(data, variables, context)
    },
    ...rest,
  })
}
