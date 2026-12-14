/**
 * The query caching and retry policy.
 *
 * The retry behaviour is the part that matters. It was a flat `retry: 1`, which retried **every**
 * failure including 4xx — deterministic answers that cannot change. Retrying those triples the
 * latency of a guaranteed failure and multiplies the load a broken client puts on the API, which is
 * exactly the traffic a rate limiter then has to absorb.
 */

import { describe, it, expect, vi } from 'vitest'
import { QUERY_DEFAULTS, REFRESH, STALE, GC_TIME, retryDelay, shouldRetry } from './queryPolicy'

const httpError = (status) => ({ response: { status } })

describe('shouldRetry', () => {
  it('never retries a 4xx', () => {
    // Deterministic: the request was wrong, or the object is not there, or the token is rejected.
    for (const status of [400, 403, 404, 409, 422, 429]) {
      expect(shouldRetry(0, httpError(status))).toBe(false)
    }
  })

  it('never retries a 401', () => {
    // The axios interceptor already refreshes once and replays the original request. Retrying here
    // as well would race it, and a second 401 means the refresh failed — so it is pointless.
    expect(shouldRetry(0, httpError(401))).toBe(false)
  })

  it('retries a 5xx', () => {
    expect(shouldRetry(0, httpError(500))).toBe(true)
    expect(shouldRetry(1, httpError(503))).toBe(true)
  })

  it('retries a network error, which has no status at all', () => {
    expect(shouldRetry(0, new Error('Network Error'))).toBe(true)
  })

  it('stops after two retries', () => {
    // Three requests total. Bounded, because an unbounded retry against a genuinely down service
    // is a denial of service with extra steps.
    expect(shouldRetry(0, httpError(500))).toBe(true)
    expect(shouldRetry(1, httpError(500))).toBe(true)
    expect(shouldRetry(2, httpError(500))).toBe(false)
  })

  it('survives an error with no response object', () => {
    expect(() => shouldRetry(0, undefined)).not.toThrow()
    expect(() => shouldRetry(0, {})).not.toThrow()
  })
})

describe('retryDelay', () => {
  it('grows with each attempt', () => {
    vi.spyOn(Math, 'random').mockReturnValue(1)
    expect(retryDelay(2)).toBeGreaterThan(retryDelay(1))
    expect(retryDelay(1)).toBeGreaterThan(retryDelay(0))
    vi.restoreAllMocks()
  })

  it('is capped', () => {
    vi.spyOn(Math, 'random').mockReturnValue(1)
    expect(retryDelay(10)).toBeLessThanOrEqual(8000)
    vi.restoreAllMocks()
  })

  it('is jittered', () => {
    // Without jitter every client that failed during the same blip retries in lockstep and
    // re-creates the spike that caused it — a thundering herd aimed at your own API.
    vi.spyOn(Math, 'random').mockReturnValue(0)
    const low = retryDelay(3)
    vi.spyOn(Math, 'random').mockReturnValue(1)
    const high = retryDelay(3)
    expect(low).toBeLessThan(high)
    vi.restoreAllMocks()
  })
})

describe('staleTime tiers', () => {
  it('are derived from how often the data changes', () => {
    expect(STALE.nightly).toBeGreaterThan(STALE.hourly)
    expect(STALE.hourly).toBeGreaterThan(STALE.userData)
    expect(STALE.userData).toBeGreaterThanOrEqual(STALE.volatile)
  })

  it('are all shorter than the refresh interval they describe', () => {
    // A staleTime longer than the refresh period means the cache outlives the data.
    expect(STALE.nightly).toBeLessThanOrEqual(REFRESH.nightly)
    expect(STALE.hourly).toBeLessThanOrEqual(REFRESH.hourly)
  })

  it('never use Infinity for nightly data', () => {
    // Tempting, and wrong: `refetchOnWindowFocus` is off, so a tab left open across the nightly
    // rebuild would never see the new numbers. A conservative value costs one request an hour; the
    // alternative is a stale dashboard that looks live.
    expect(Number.isFinite(STALE.nightly)).toBe(true)
  })
})

describe('gcTime', () => {
  it('outlives the longest staleTime', () => {
    // An entry garbage-collected before it goes stale was never cached at all.
    expect(GC_TIME).toBeGreaterThanOrEqual(STALE.nightly)
  })
})

describe('QUERY_DEFAULTS', () => {
  it('carries the policy, not a set of magic numbers', () => {
    expect(QUERY_DEFAULTS.retry).toBe(shouldRetry)
    expect(QUERY_DEFAULTS.retryDelay).toBe(retryDelay)
    expect(QUERY_DEFAULTS.staleTime).toBe(STALE.nightly)
  })

  it('does not refetch on window focus', () => {
    // The tab-switch refetch was a real complaint; it stays off.
    expect(QUERY_DEFAULTS.refetchOnWindowFocus).toBe(false)
  })
})
