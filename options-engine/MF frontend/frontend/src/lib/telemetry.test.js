import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { routeLabel, record, trackEvent, flush, stopTelemetry } from './telemetry'

/**
 * UX-041 — the RUM. It must never be able to break a page, so the tests pin the guards as much as
 * the happy path.
 */

beforeEach(() => {
  window.localStorage.clear()
  stopTelemetry()
  vi.stubGlobal('fetch', vi.fn(() => Promise.resolve({ ok: true })))
})

afterEach(() => {
  vi.unstubAllGlobals()
  window.localStorage.clear()
})

describe('routeLabel', () => {
  it('collapses an id to a stable route label', () => {
    expect(routeLabel('/funds/123456')).toBe('/funds/:id')
    expect(routeLabel('/amc/42')).toBe('/amc/:id')
    expect(routeLabel('/recommendations/abc-123')).toBe('/recommendations/abc-123')
  })

  it('keeps a plain route as-is', () => {
    expect(routeLabel('/screener')).toBe('/screener')
    expect(routeLabel('/')).toBe('/')
  })

  it('is total — no input makes it throw', () => {
    expect(routeLabel(undefined)).toBe('/')
    expect(routeLabel(null)).toBe('/')
    expect(routeLabel('')).toBe('/')
  })
})

describe('buffering and flush', () => {
  it('posts buffered metrics and events, then clears the buffer', async () => {
    record('lcp', 1200.456, '/dashboard')
    trackEvent('compare.created')
    flush()

    expect(fetch).toHaveBeenCalledTimes(1)
    const [url, opts] = fetch.mock.calls[0]
    expect(url).toContain('/monitoring/ux-metrics')
    const body = JSON.parse(opts.body)
    expect(body.metrics).toEqual([{ metric: 'lcp', route: '/dashboard', value: 1200.46 }])
    expect(body.events).toEqual(['compare.created'])

    // A second flush with an empty buffer is a no-op (no spurious request).
    flush()
    expect(fetch).toHaveBeenCalledTimes(1)
  })

  it('ignores non-finite and negative values', () => {
    record('lcp', NaN, '/x')
    record('cls', -1, '/x')
    record('inp', Infinity, '/x')
    flush()
    expect(fetch).not.toHaveBeenCalled()
  })

  it('is completely disabled by the opt-out flag', () => {
    window.localStorage.setItem('mfv1:telemetry:off', '1')
    record('lcp', 900)
    trackEvent('x')
    flush()
    expect(fetch).not.toHaveBeenCalled()
  })

  it('never throws when fetch is missing', () => {
    vi.unstubAllGlobals()
    vi.stubGlobal('fetch', undefined)
    record('lcp', 900)
    expect(() => flush()).not.toThrow()
  })
})
