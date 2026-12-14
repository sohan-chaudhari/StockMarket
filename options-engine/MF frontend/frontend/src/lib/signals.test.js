import { describe, it, expect } from 'vitest'
import { signedPct, directionMark, directionLabel } from './signals'

/**
 * UX-025 — anything colour carries must also be carried by text, for both WCAG 1.4.1 and the
 * screen reader. These are the primitives the AMC table and the Screener use.
 */

describe('signedPct', () => {
  it('signs a gain so colour is not the only signal', () => {
    expect(signedPct(0.1234)).toBe('+12.3%')
    expect(signedPct(0.1234, 2)).toBe('+12.34%')
  })

  it('keeps the minus for a loss', () => {
    expect(signedPct(-0.05)).toBe('-5.0%')
  })

  it('does not sign zero', () => {
    expect(signedPct(0)).toBe('0.0%')
  })

  it('is honest about a missing value', () => {
    expect(signedPct(null)).toBe('—')
    expect(signedPct(undefined)).toBe('—')
    expect(signedPct(NaN)).toBe('—')
  })
})

describe('directionMark / directionLabel', () => {
  it('gives each direction a glyph and words', () => {
    expect(directionMark('top')).toBe('▲')
    expect(directionMark('bottom')).toBe('▼')
    expect(directionLabel('top')).toBe('top quartile')
    expect(directionLabel('bottom')).toBe('bottom quartile')
  })

  it('returns nothing for an unknown direction', () => {
    expect(directionMark('middle')).toBe('')
    expect(directionMark(null)).toBe('')
    expect(directionLabel(undefined)).toBe('')
  })
})
