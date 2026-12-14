import { describe, it, expect, beforeEach } from 'vitest'
import { clearUserState, claimClientState, USER_SCOPED_KEYS } from './clientState'

/**
 * UX-002 — per-user client state must never leak between accounts on the same browser, while the
 * same user's saved screens survive a re-login.
 */

beforeEach(() => {
  window.localStorage.clear()
  window.sessionStorage.clear()
})

function seed() {
  for (const key of USER_SCOPED_KEYS) {
    window.localStorage.setItem(key, 'value')
    window.sessionStorage.setItem(key, 'value')
  }
}

describe('clientState', () => {
  it('lists the per-user keys it owns', () => {
    expect(USER_SCOPED_KEYS).toContain('leveraged.watchlist')
    expect(USER_SCOPED_KEYS).toContain('leveraged.saved_screens')
    expect(USER_SCOPED_KEYS).toContain('leveraged.assistant_chat')
  })

  it('clearUserState removes every scoped key from both stores', () => {
    seed()
    clearUserState()
    for (const key of USER_SCOPED_KEYS) {
      expect(window.localStorage.getItem(key)).toBeNull()
      expect(window.sessionStorage.getItem(key)).toBeNull()
    }
  })

  it('claimClientState keeps the same user\'s state (convenience preserved)', () => {
    seed()
    claimClientState(42)
    expect(claimClientState(42)).toBe(false)
    expect(window.localStorage.getItem('leveraged.watchlist')).toBe('value')
  })

  it('claimClientState wipes state when a different user takes over the browser', () => {
    seed()
    claimClientState(42)
    const cleared = claimClientState(99)
    expect(cleared).toBe(true)
    expect(window.localStorage.getItem('leveraged.watchlist')).toBeNull()
    expect(window.localStorage.getItem('leveraged.saved_screens')).toBeNull()
  })

  it('a missing or empty user id never clears anything', () => {
    seed()
    expect(claimClientState(null)).toBe(false)
    expect(claimClientState('')).toBe(false)
    expect(window.localStorage.getItem('leveraged.watchlist')).toBe('value')
  })
})
