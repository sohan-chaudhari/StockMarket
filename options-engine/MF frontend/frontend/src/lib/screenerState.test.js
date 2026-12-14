/**
 * Screener work state — filters, search and sort, persisted with a TTL.
 *
 * The behaviour worth pinning is the TTL, because the failure it prevents is **silent**: a stale
 * filter does not throw, it shows a plausible-looking short list and the user has no idea why it is
 * short. That is worse than no filter at all.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import {
  SCREENER_STATE_KEY,
  SCREENER_STATE_TTL_MS,
  clearScreenerState,
  hasFreshScreenerState,
  loadScreenerState,
  saveScreenerState,
} from './screenerState'

// Raw source, for the two assertions about how the module is *wired up*. A `?raw` import works in
// the browser-like test environment where `require` does not.
import screenerSource from '../pages/Screener.jsx?raw'
import appSource from '../App.jsx?raw'

const STATE = {
  filters: { category: 'Large Cap Fund', cap: 'large' },
  searchInput: 'hdfc',
  filterQuery: 'hdfc',
  sortKey: 'sharpe',
  sortDir: 'desc',
  page: 3,
}

describe('screenerState', () => {
  beforeEach(() => localStorage.clear())
  afterEach(() => vi.restoreAllMocks())

  it('round-trips the work state', () => {
    saveScreenerState(STATE)
    expect(loadScreenerState()).toEqual(STATE)
  })

  it('stamps the time it was saved', () => {
    saveScreenerState(STATE, 1_700_000_000_000)
    const raw = JSON.parse(localStorage.getItem(SCREENER_STATE_KEY))
    expect(raw.at).toBe(1_700_000_000_000)
  })

  it('returns null when nothing was saved', () => {
    expect(loadScreenerState()).toBeNull()
  })

  describe('the TTL', () => {
    it('restores a state that is still fresh', () => {
      const now = 1_700_000_000_000
      saveScreenerState(STATE, now)
      expect(loadScreenerState(now + SCREENER_STATE_TTL_MS - 1000)).toEqual(STATE)
    })

    it('drops a state that has expired', () => {
      const now = 1_700_000_000_000
      saveScreenerState(STATE, now)
      expect(loadScreenerState(now + SCREENER_STATE_TTL_MS + 1)).toBeNull()
    })

    it('DELETES the expired entry rather than merely ignoring it', () => {
      // Otherwise it sits in storage forever and every load re-checks a timestamp for a state
      // nobody will ever use.
      const now = 1_700_000_000_000
      saveScreenerState(STATE, now)
      loadScreenerState(now + SCREENER_STATE_TTL_MS + 1)
      expect(localStorage.getItem(SCREENER_STATE_KEY)).toBeNull()
    })

    it('is 30 minutes, chosen against how the data changes', () => {
      // The screener universe is rebuilt nightly, so within a working session the data is stable
      // and the filter is genuinely resumable. Past that, the user has moved on to a new question.
      expect(SCREENER_STATE_TTL_MS).toBe(30 * 60 * 1000)
    })

    it('treats a missing timestamp as expired', () => {
      localStorage.setItem(SCREENER_STATE_KEY, JSON.stringify({ filters: {} }))
      expect(loadScreenerState()).toBeNull()
    })
  })

  describe('the whitelist', () => {
    it('persists only the work-state fields', () => {
      // A whitelist, so a new piece of transient UI state cannot leak into storage just by being
      // added to the component.
      saveScreenerState({ ...STATE, expanded: 'some-row', selected: [1, 2, 3], colsOpen: true })
      const loaded = loadScreenerState()
      expect(loaded).not.toHaveProperty('expanded')
      expect(loaded).not.toHaveProperty('selected')
      expect(loaded).not.toHaveProperty('colsOpen')
    })

    it('ignores fields that are absent rather than storing undefined', () => {
      saveScreenerState({ sortKey: 'alpha' })
      expect(loadScreenerState()).toEqual({ sortKey: 'alpha' })
    })
  })

  describe('resilience', () => {
    it('returns null on corrupt JSON rather than throwing', () => {
      localStorage.setItem(SCREENER_STATE_KEY, '{not json')
      expect(() => loadScreenerState()).not.toThrow()
      expect(loadScreenerState()).toBeNull()
    })

    it('returns null when the stored value is not an object', () => {
      localStorage.setItem(SCREENER_STATE_KEY, '"a string"')
      expect(loadScreenerState()).toBeNull()
    })

    it('never throws when storage is unavailable', () => {
      vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('denied') })
      expect(loadScreenerState()).toBeNull()
      vi.restoreAllMocks()

      vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('denied') })
      expect(saveScreenerState(STATE)).toBe(false)
    })
  })

  describe('clearing', () => {
    it('forgets the state', () => {
      saveScreenerState(STATE)
      clearScreenerState()
      expect(loadScreenerState()).toBeNull()
    })

    it('is what the Screener reset action calls', () => {
      // Otherwise the reset is undone by the next visit — the page would restore the filters the
      // user just cleared, which is the most confusing possible outcome of pressing "reset".
      const resetFn = screenerSource.split('function resetAll()')[1].split('}')[0]
      expect(resetFn).toContain('clearScreenerState()')
    })
  })

  describe('hasFreshScreenerState', () => {
    it('is false with nothing saved', () => {
      expect(hasFreshScreenerState()).toBe(false)
    })

    it('is true with a fresh state', () => {
      saveScreenerState(STATE)
      expect(hasFreshScreenerState()).toBe(true)
    })

    it('is false once expired', () => {
      const now = 1_700_000_000_000
      saveScreenerState(STATE, now)
      expect(hasFreshScreenerState(now + SCREENER_STATE_TTL_MS + 1)).toBe(false)
    })
  })
})

describe('the root route', () => {
  it('has an explicit route, so `/` cannot fall through to the 404 page', () => {
    // It had none: `/` matched `path="*"` and rendered NotFound, which offers a "Go to dashboard"
    // button — so the page looked like a broken redirect rather than a missing route.
    expect(appSource).toContain('<Route path="/" element={<Navigate to="/dashboard" replace />} />')
  })

  it('puts it INSIDE the auth guard, so a signed-out visitor goes to login', () => {
    const guarded = appSource.split('<Route element={<PrivateRoute />}>')[1]
    expect(guarded.split('</Route>')[0]).toContain('path="/"')
  })
})
