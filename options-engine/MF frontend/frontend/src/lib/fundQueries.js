import { useQuery } from '@tanstack/react-query'
import client from '../api/client'

/**
 * Canonical fund-scoped queries.
 *
 * Why this module exists
 * ----------------------
 * The fund-detail page fired the **same** endpoints several times with raw `client.get` inside
 * `useEffect`: `quality-tier` from `QualitySummary` and `FundCard`, `peer-analysis` from
 * `QualitySummary`, `KeyMetricsPanel` and `FundCard`. Raw fetches bypass React Query, so they are
 * neither deduplicated nor cached, and navigating back re-fetched everything.
 *
 * Routing them through one hook per (endpoint, params) means React Query serves the second and
 * later callers from cache — the browser makes one request, not three. The query keys are declared
 * here so two components can never drift onto different keys for the same data.
 *
 * Freshness: tiers and peer snapshots are rebuilt by the nightly pipeline, so a 15-minute stale
 * window is a freshness *margin*, not a gamble. NAV series are end-of-day too; 10 minutes.
 */

export const fundQueryKeys = {
  qualityTier: (code) => ['fund-quality-tier', String(code)],
  qualityTierHistory: (code) => ['fund-quality-tier-history', String(code)],
  peerAnalysis: (code) => ['fund-peer-analysis', String(code)],
  navHistory: (code, years, resample) => ['fund-nav', String(code), years, resample],
  distribution: (code, metric, scope) => ['fund-distribution', String(code), metric, scope],
}

const TIER_STALE_MS = 15 * 60 * 1000
const PEER_STALE_MS = 15 * 60 * 1000
const NAV_STALE_MS = 10 * 60 * 1000

// A 4xx is a **state**, not a transient failure: `422 BELOW_MIN_PEERS`, `404`, `403`.
// Retrying it multiplied the request (four observers × three retries × every remount).
// One attempt, then the cached error is served; the UI already renders `below`.
export const RETRY_ONLY_TRANSIENT = (failureCount, error) => {
  const status = error?.response?.status
  if (status && status >= 400 && status < 500) return false
  return failureCount < 1
}

// Nightly data plus a page that mounts several cohort sections: refetching on every
// mount/focus/reconnect is what turned one 422 into a request storm.
const QUERY_DEFAULTS = {
  retry: RETRY_ONLY_TRANSIENT,
  refetchOnMount: false,
  refetchOnWindowFocus: false,
  refetchOnReconnect: false,
}

/** The certified quality tier for a fund (latest engine version). */
export function useQualityTier(code, { enabled = true } = {}) {
  return useQuery({
    ...QUERY_DEFAULTS,
    queryKey: fundQueryKeys.qualityTier(code),
    enabled: enabled && Boolean(code),
    staleTime: TIER_STALE_MS,
    queryFn: async () => (await client.get(`/funds/${code}/quality-tier`)).data,
  })
}

/** The quality-tier *history* (for trend charts) — a different endpoint shape, its own key. */
export function useQualityTierHistory(code, { enabled = true } = {}) {
  return useQuery({
    ...QUERY_DEFAULTS,
    queryKey: fundQueryKeys.qualityTierHistory(code),
    enabled: enabled && Boolean(code),
    staleTime: TIER_STALE_MS,
    queryFn: async () => (
      await client.get(`/funds/${code}/quality-tier`, { params: { history: 1 } })
    ).data,
  })
}

/**
 * Peer-group ranking within the fund's own category + plan cohort.
 *
 * A cohort smaller than the minimum is refused with `422 BELOW_MIN_PEERS` — a legitimate state
 * (the UI shows "fewer than 8 peers"), not a transient failure, so the global retry policy leaves
 * it alone.
 */
export function usePeerAnalysis(code, { enabled = true } = {}) {
  return useQuery({
    ...QUERY_DEFAULTS,
    queryKey: fundQueryKeys.peerAnalysis(code),
    enabled: enabled && Boolean(code),
    staleTime: PEER_STALE_MS,
    queryFn: async () => (await client.get(`/funds/${code}/peer-analysis`)).data,
  })
}

/** A NAV series for charting, keyed on the resample so callers never share mismatched shapes. */
export function useNavHistory(code, years = 3, resample = 'monthly', { enabled = true } = {}) {
  return useQuery({
    ...QUERY_DEFAULTS,
    queryKey: fundQueryKeys.navHistory(code, years, resample),
    enabled: enabled && Boolean(code),
    staleTime: NAV_STALE_MS,
    queryFn: async () => (
      await client.get(`/funds/${code}/nav-history`, { params: { years, resample } })
    ).data,
  })
}

/** Status helper: map a peer-analysis error to the UI's `below` / `unavailable` distinction. */
export function peerAnalysisStatus(query) {
  if (query.isLoading) return 'loading'
  if (query.isSuccess && query.data) return 'ok'
  const resp = query.error?.response
  if (resp?.status === 422 && resp?.data?.code === 'BELOW_MIN_PEERS') return 'below'
  return 'unavailable'
}

/** Status helper for the quality tier (503 = not yet certified). */
export function qualityTierStatus(query) {
  if (query.isLoading) return 'loading'
  if (query.isSuccess && query.data) return 'ok'
  if (query.error?.response?.status === 503) return 'unavailable'
  return 'error'
}
