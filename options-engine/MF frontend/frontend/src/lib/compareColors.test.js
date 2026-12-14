import { describe, it, expect } from 'vitest'
import { COMPARE_PALETTE, CONTEXT_COLOR, BENCHMARK_COLOR, fundColor, orderFunds, colorMap } from './compareColors'

// WCAG 2.2 relative luminance + contrast ratio.
function luminance(hex) {
  const c = hex.replace('#', '')
  const [r, g, b] = [0, 2, 4].map((i) => {
    const v = parseInt(c.slice(i, i + 2), 16) / 255
    return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4)
  })
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}
function contrast(a, b) {
  const la = luminance(a)
  const lb = luminance(b)
  const [hi, lo] = la > lb ? [la, lb] : [lb, la]
  return (hi + 0.05) / (lo + 0.05)
}

const SURFACES = ['#0B0B0B', '#131313']

describe('compareColors — accessibility', () => {
  it('every fund colour clears the WCAG 1.4.11 3:1 non-text contrast on both dark surfaces', () => {
    for (const color of COMPARE_PALETTE) {
      for (const surface of SURFACES) {
        expect(contrast(color, surface), `${color} on ${surface}`).toBeGreaterThanOrEqual(3)
      }
    }
  })

  it('gives five distinct hues (no repeats within the ceiling)', () => {
    expect(new Set(COMPARE_PALETTE).size).toBe(COMPARE_PALETTE.length)
    expect(COMPARE_PALETTE.length).toBeGreaterThanOrEqual(5)
  })

  it('assigns a stable colour by pinned order and offsets context series', () => {
    expect(fundColor(0)).toBe(COMPARE_PALETTE[0])
    expect(fundColor(1)).toBe(COMPARE_PALETTE[1])
    expect(CONTEXT_COLOR).not.toBe(COMPARE_PALETTE[0])
    expect(BENCHMARK_COLOR).not.toBe(CONTEXT_COLOR)
  })

  it('keeps a fund the same colour regardless of how many are selected', () => {
    const funds = [
      { scheme_code: 'A', scheme_name: 'A' },
      { scheme_code: 'B', scheme_name: 'B' },
      { scheme_code: 'C', scheme_name: 'C' },
    ]
    const two = orderFunds(funds.slice(0, 2), new Set())
    const three = orderFunds(funds, new Set())
    const m2 = colorMap(two)
    const m3 = colorMap(three)
    expect(m2.A).toBe(m3.A)
    expect(m2.B).toBe(m3.B)
  })

  it('moves a pinned fund to the front (and re-colours by new position)', () => {
    const funds = [
      { scheme_code: 'A', scheme_name: 'A' },
      { scheme_code: 'B', scheme_name: 'B' },
    ]
    const ordered = orderFunds(funds, new Set(['B']))
    expect(ordered[0].scheme_code).toBe('B')
    expect(ordered[0].color).toBe(COMPARE_PALETTE[0])
  })
})
