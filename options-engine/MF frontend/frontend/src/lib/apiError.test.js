import { describe, it, expect } from 'vitest'
import userMessage from './apiError'

/**
 * UX-017 — a user-facing error must say what happened and what to do, never a status code or an
 * identifier. These pin the cases the audit found leaking to the DOM.
 */

describe('userMessage', () => {
  it('passes through a message the server wrote for a person', () => {
    const err = { response: { status: 403, data: { error: 'That code is invalid or has expired.' } } }
    expect(userMessage(err)).toBe('That code is invalid or has expired.')
  })

  it('replaces axios\'s own "Request failed with status code 500"', () => {
    // Exactly what Goals.jsx / Profile.jsx used to print.
    const err = { message: 'Request failed with status code 500', response: { status: 500, data: {} } }
    expect(userMessage(err)).toBe('The server had a problem. Please try again.')
  })

  it('replaces a snake_case identifier', () => {
    const err = { response: { status: 503, data: { error: 'LEDGER_SCHEMA_MISSING' } } }
    expect(userMessage(err)).toBe('This service is temporarily unavailable. Please try again shortly.')
  })

  it('maps common status classes when the server sends nothing human', () => {
    expect(userMessage({ response: { status: 401 } })).toMatch(/sign in again/i)
    expect(userMessage({ response: { status: 404 } })).toMatch(/could not find/i)
    expect(userMessage({ response: { status: 429 } })).toMatch(/too many requests/i)
    expect(userMessage({ response: { status: 422 } })).toMatch(/not valid/i)
  })

  it('handles a network failure with no response', () => {
    expect(userMessage({ code: 'ERR_NETWORK', message: 'Network Error' })).toMatch(/connection/i)
    expect(userMessage({ code: 'ECONNABORTED' })).toMatch(/too long/i)
  })

  it('falls back when given nothing', () => {
    expect(userMessage(null, 'Fallback text.')).toBe('Fallback text.')
    expect(userMessage(undefined)).toBeTruthy()
  })
})
