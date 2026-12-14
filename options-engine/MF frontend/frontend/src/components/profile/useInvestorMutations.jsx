import { useApiMutation } from '../../lib/query'

/**
 * Every investor mutation invalidates BOTH canonical cache keys so the
 * Dashboard, Profile hub and Goals workspace never drift apart. Extra
 * sub-caches (e.g. a goal's contributions) can be appended via `invalidateKeys`.
 */
const INVESTOR_KEYS = [['investor-profile'], ['investor-goals']]

export function useInvestorMutation(mutationFn, opts = {}) {
  const { invalidateKeys: extra, ...rest } = opts
  const extraKeys = extra ? (Array.isArray(extra[0]) ? extra : [extra]) : []
  return useApiMutation(mutationFn, { invalidateKeys: [...INVESTOR_KEYS, ...extraKeys], ...rest })
}
