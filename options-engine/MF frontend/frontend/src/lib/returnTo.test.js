import { describe, it, expect } from 'vitest'
import { safeReturnPath, loginUrlWithNext } from './returnTo'

/**
 * UX-005 — the post-login destination must be a relative in-app path, so a crafted `?next=` cannot
 * turn the login screen into an open redirect, and it can never loop back to the auth screens.
 */

describe('safeReturnPath', () => {
  it('accepts a normal in-app path with query', () => {
    expect(safeReturnPath('/portfolio?tab=plan')).toBe('/portfolio?tab=plan')
    expect(safeReturnPath('/funds/123')).toBe('/funds/123')
  })

  it('rejects protocol-relative and absolute URLs (open-redirect guard)', () => {
    expect(safeReturnPath('//evil.example.com')).toBeNull()
    expect(safeReturnPath('https://evil.example.com')).toBeNull()
    expect(safeReturnPath('javascript:alert(1)')).toBeNull()
  })

  it('rejects the auth screens to avoid a redirect loop', () => {
    expect(safeReturnPath('/login')).toBeNull()
    expect(safeReturnPath('/login?next=/dashboard')).toBeNull()
    expect(safeReturnPath('/register')).toBeNull()
  })

  it('rejects non-strings and empty values', () => {
    expect(safeReturnPath(null)).toBeNull()
    expect(safeReturnPath(undefined)).toBeNull()
    expect(safeReturnPath('')).toBeNull()
    expect(safeReturnPath('   ')).toBeNull()
    expect(safeReturnPath(42)).toBeNull()
  })
})

describe('loginUrlWithNext', () => {
  it('encodes a safe target', () => {
    expect(loginUrlWithNext('/screener?page=2')).toBe('/login?next=%2Fscreener%3Fpage%3D2')
  })
})
