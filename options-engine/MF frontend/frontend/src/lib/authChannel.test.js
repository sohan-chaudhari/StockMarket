import { describe, it, expect, beforeEach, vi } from 'vitest'
import {
  savePendingSignup, loadPendingSignup, clearPendingSignup,
  broadcastVerified, onVerifiedElsewhere,
} from './authChannel'

/**
 * These cover the two problems reported from real use:
 *   * the signup wizard lost its place when the tab changed
 *   * a tab verifying via the email link left other tabs stuck on the code screen
 */

describe('pending signup survives a remount', () => {
  beforeEach(() => { sessionStorage.clear() })

  it('saves and loads the pending signup', () => {
    savePendingSignup({ email: 'a@b.com', userId: 7 })
    const p = loadPendingSignup()
    expect(p.email).toBe('a@b.com')
    expect(p.userId).toBe(7)
  })

  it('returns null when nothing is pending', () => {
    expect(loadPendingSignup()).toBeNull()
  })

  it('clears', () => {
    savePendingSignup({ email: 'a@b.com', userId: 7 })
    clearPendingSignup()
    expect(loadPendingSignup()).toBeNull()
  })

  it('ignores a stale entry older than 24h', () => {
    // A day-old pending signup must not hijack a later visit.
    sessionStorage.setItem('mfv1:auth:pending', JSON.stringify({
      email: 'old@b.com', userId: 1, at: Date.now() - 25 * 60 * 60 * 1000,
    }))
    expect(loadPendingSignup()).toBeNull()
  })

  it('survives malformed json rather than throwing', () => {
    sessionStorage.setItem('mfv1:auth:pending', '{not json')
    expect(loadPendingSignup()).toBeNull()
  })

  it('does NOT store the password', () => {
    // Only what is needed to finish verification. A password in sessionStorage is a liability.
    savePendingSignup({ email: 'a@b.com', userId: 7, password: 'secret' })
    expect(JSON.stringify(loadPendingSignup())).not.toContain('secret')
  })
})

describe('verification is broadcast to other tabs', () => {
  beforeEach(() => { localStorage.clear() })

  it('writes the user id so a tab can decide if it cares', () => {
    broadcastVerified(42)
    const raw = JSON.parse(localStorage.getItem('mfv1:auth:verified'))
    expect(raw.userId).toBe('42')
  })

  it('notifies listeners on the storage event', () => {
    const seen = []
    const off = onVerifiedElsewhere((id) => seen.push(id))

    // The browser fires `storage` in OTHER tabs; simulate it here.
    window.dispatchEvent(new StorageEvent('storage', {
      key: 'mfv1:auth:verified',
      newValue: JSON.stringify({ userId: '42', at: Date.now() }),
    }))

    expect(seen).toEqual(['42'])
    off()
  })

  it('stops notifying after unsubscribe', () => {
    const seen = []
    const off = onVerifiedElsewhere((id) => seen.push(id))
    off()
    window.dispatchEvent(new StorageEvent('storage', {
      key: 'mfv1:auth:verified',
      newValue: JSON.stringify({ userId: '42' }),
    }))
    expect(seen).toEqual([])
  })

  it('ignores unrelated keys and malformed values', () => {
    const seen = []
    const off = onVerifiedElsewhere((id) => seen.push(id))
    window.dispatchEvent(new StorageEvent('storage', { key: 'something-else', newValue: 'x' }))
    window.dispatchEvent(new StorageEvent('storage', {
      key: 'mfv1:auth:verified', newValue: '{bad',
    }))
    expect(seen).toEqual([])
    off()
  })
})
