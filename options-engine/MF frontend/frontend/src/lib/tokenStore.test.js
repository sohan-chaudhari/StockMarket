/**
 * The access token lives in memory (ADR-066).
 *
 * These tests guard the *property*, not the implementation: the token must never reach
 * `localStorage`. That is the whole point of the change — a token in `localStorage` is readable by
 * any script on the page, and an XSS that reads it walks away with a live session.
 *
 * The last test is a source-level guard. It fails if any file writes an access token to storage,
 * which is exactly how the previous design would creep back in — one convenient `setItem` at a
 * time, each looking harmless in isolation.
 */

import { describe, it, expect, beforeEach } from 'vitest'
import { getAccessToken, setAccessToken, clearAccessToken, hasAccessToken } from './tokenStore'

describe('tokenStore', () => {
  beforeEach(() => {
    clearAccessToken()
    localStorage.clear()
  })

  it('starts empty', () => {
    expect(getAccessToken()).toBeNull()
    expect(hasAccessToken()).toBe(false)
  })

  it('holds a token in memory', () => {
    setAccessToken('a-real-token')
    expect(getAccessToken()).toBe('a-real-token')
    expect(hasAccessToken()).toBe(true)
  })

  it('clears', () => {
    setAccessToken('a-real-token')
    clearAccessToken()
    expect(getAccessToken()).toBeNull()
  })

  it('never writes the token to localStorage', () => {
    setAccessToken('a-real-token')
    expect(localStorage.length).toBe(0)
    expect(localStorage.getItem('access_token')).toBeNull()
  })

  it('never writes the token to sessionStorage', () => {
    setAccessToken('a-real-token')
    expect(sessionStorage.length).toBe(0)
  })

  it('is shared across importers, which is why it is a module and not React state', async () => {
    // `api/client.js` needs the token on every request and is not a component. A plain module is
    // the only thing both it and the auth context can share without a circular import.
    setAccessToken('shared-token')
    const again = await import('./tokenStore')
    expect(again.getAccessToken()).toBe('shared-token')
  })

  it('rejects a non-string, so "undefined" can never become a token', () => {
    // The old code did `setItem('access_token', data.access_token)` on a response with no such
    // field, storing the literal string "undefined" — a token-shaped value that fails every
    // request it is attached to and looks like a server bug from the outside.
    setAccessToken(undefined)
    expect(getAccessToken()).toBeNull()
    setAccessToken(null)
    expect(getAccessToken()).toBeNull()
    setAccessToken('')
    expect(getAccessToken()).toBeNull()
    setAccessToken(12345)
    expect(getAccessToken()).toBeNull()
  })
})

describe('no access token is persisted anywhere', () => {
  it('no source file writes a token to localStorage or sessionStorage', async () => {
    // Loads every source file as raw text, which is genuinely slow under a loaded suite — hence
    // the explicit timeout rather than the 5s default.
    const modules = import.meta.glob('../**/*.{js,jsx}', { query: '?raw', import: 'default' })
    const offenders = []

    for (const [path, load] of Object.entries(modules)) {
      if (path.includes('.test.')) continue
      const source = await load()
      // Look for a storage write whose key mentions a token.
      const pattern = /(local|session)Storage\.setItem\(\s*['"][^'"]*token[^'"]*['"]/gi
      if (pattern.test(source)) offenders.push(path)
    }

    expect(offenders, `these files persist a token: ${offenders.join(', ') || '(none reported)'}`)
      .toEqual([])
  }, 30000)
})
