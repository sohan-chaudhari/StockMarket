import { describe, it, expect, vi, beforeEach } from 'vitest'
import { broadcastLogout, onLogoutElsewhere, broadcastVerified, onVerifiedElsewhere } from './authChannel'

/**
 * UX-040 — cross-tab logout. Access tokens live in memory per tab, so before this a logout in one
 * tab left every other tab believing it was signed in until its own next 401 (up to the access-token
 * lifetime) — an unlocked session on a shared machine. The mechanism is a `storage` event, which
 * fires in every tab EXCEPT the writer, which is exactly right: the writing tab signs itself out.
 */

beforeEach(() => {
  window.localStorage.clear()
})

describe('logout broadcast', () => {
  it('announces on localStorage so other tabs receive a storage event', () => {
    broadcastLogout()
    const raw = window.localStorage.getItem('mfv1:auth:logout')
    expect(raw).toBeTruthy()
    expect(JSON.parse(raw).at).toBeGreaterThan(0)
  })

  it('fires the listener for the logout key only', () => {
    const cb = vi.fn()
    const unsubscribe = onLogoutElsewhere(cb)

    window.dispatchEvent(new StorageEvent('storage', { key: 'mfv1:auth:verified', newValue: '{}' }))
    expect(cb).not.toHaveBeenCalled()

    window.dispatchEvent(new StorageEvent('storage', { key: 'mfv1:auth:logout', newValue: '{"at":1}' }))
    expect(cb).toHaveBeenCalledTimes(1)

    unsubscribe()
    window.dispatchEvent(new StorageEvent('storage', { key: 'mfv1:auth:logout', newValue: '{"at":2}' }))
    expect(cb).toHaveBeenCalledTimes(1)
  })

  it('does not fire on an empty value (a removal)', () => {
    const cb = vi.fn()
    const unsubscribe = onLogoutElsewhere(cb)
    window.dispatchEvent(new StorageEvent('storage', { key: 'mfv1:auth:logout', newValue: null }))
    expect(cb).not.toHaveBeenCalled()
    unsubscribe()
  })
})

describe('verification broadcast still works (regression)', () => {
  it('fires only for the verified key, carrying the user id', () => {
    const cb = vi.fn()
    const unsubscribe = onVerifiedElsewhere(cb)
    broadcastVerified(42)
    window.dispatchEvent(new StorageEvent('storage', {
      key: 'mfv1:auth:verified', newValue: JSON.stringify({ userId: '42', at: 1 }),
    }))
    expect(cb).toHaveBeenCalledWith('42')
    unsubscribe()
  })
})
