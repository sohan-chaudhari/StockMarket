import { describe, it, expect } from 'vitest'
import { cellColor, quartileColor, semanticCell, NEUTRAL_CELL, alpha } from './conditionalFormat'
import { theme } from './theme'

const P = theme.positive.base
const N = theme.negative.base
const W = theme.warning.base
const A = theme.accent.base

describe('alpha', () => {
  it('blends a hex colour into an rgba string', () => {
    expect(alpha('#ffffff', 0.5)).toBe('rgba(255,255,255,0.5)')
    expect(alpha('#000', 0)).toBe('rgba(0,0,0,0)')
  })

  it('passes non-hex input through unchanged', () => {
    expect(alpha('rgba(1,2,3,0.4)', 0.5)).toBe('rgba(1,2,3,0.4)')
    expect(alpha(null, 0.5)).toBeNull()
  })
})

describe('cellColor', () => {
  it('returns the neutral cell for null / undefined / NaN / empty string', () => {
    for (const v of [null, undefined, NaN, '', Infinity]) {
      expect(cellColor(v).color).toBe(theme.text.muted)
      expect(cellColor(v).bg).toBe(NEUTRAL_CELL.bg)
    }
  })

  it('grades higher-is-better from worst (negative) to best (positive)', () => {
    expect(cellColor(0, { min: 0, max: 100 }).color).toBe(N)
    expect(cellColor(50, { min: 0, max: 100 }).color).toBe(W)
    expect(cellColor(100, { min: 0, max: 100 }).color).toBe(P)
  })

  it('flips the scale when direction is lower-is-better', () => {
    expect(cellColor(0, { min: 0, max: 100, direction: 'lower' }).color).toBe(P)
    expect(cellColor(100, { min: 0, max: 100, direction: 'lower' }).color).toBe(N)
  })

  it('treats an unknown range as mid-scale rather than guessing', () => {
    expect(cellColor(123).color).toBe(W)
  })

  it('clamps out-of-range values to the endpoints', () => {
    expect(cellColor(150, { min: 0, max: 100 }).color).toBe(P)
    expect(cellColor(-50, { min: 0, max: 100 }).color).toBe(N)
  })

  it('handles a min-only bound', () => {
    expect(cellColor(10, { min: 5 }).color).toBe(P)
    expect(cellColor(3, { min: 5 }).color).toBe(W)
  })

  it('handles a max-only bound', () => {
    expect(cellColor(10, { max: 20 }).color).toBe(N)
    expect(cellColor(25, { max: 20 }).color).toBe(W)
  })

  it('accepts a custom worst-to-best palette', () => {
    const palette = ['#111111', '#222222', '#333333', '#444444']
    expect(cellColor(0, { min: 0, max: 100, palette }).color).toBe('#111111')
    expect(cellColor(100, { min: 0, max: 100, palette }).color).toBe('#444444')
  })

  it('parses numeric strings like numbers', () => {
    expect(cellColor('100', { min: 0, max: 100 }).color).toBe(P)
  })

  it('always returns bg / fg / color fields', () => {
    const c = cellColor(70, { min: 0, max: 100 })
    expect(typeof c.bg).toBe('string')
    expect(typeof c.fg).toBe('string')
    expect(typeof c.color).toBe('string')
  })
})

describe('quartileColor', () => {
  it('returns a neutral, unbanded cell for null', () => {
    const q = quartileColor(null)
    expect(q.quartile).toBeNull()
    expect(q.color).toBe(theme.text.muted)
  })

  it('maps Q1 (best) to green and Q4 (worst) to red on a 0–100 percentile', () => {
    expect(quartileColor(100)).toMatchObject({ quartile: 1, color: P })
    expect(quartileColor(75)).toMatchObject({ quartile: 1, color: P })
    expect(quartileColor(74.9)).toMatchObject({ quartile: 2, color: A })
    expect(quartileColor(50)).toMatchObject({ quartile: 2, color: A })
    expect(quartileColor(49.9)).toMatchObject({ quartile: 3, color: W })
    expect(quartileColor(25)).toMatchObject({ quartile: 3, color: W })
    expect(quartileColor(24.9)).toMatchObject({ quartile: 4, color: N })
    expect(quartileColor(0)).toMatchObject({ quartile: 4, color: N })
  })

  it('inverts the quartile when a higher percentile is worse', () => {
    expect(quartileColor(10, { higherIsBetter: false })).toMatchObject({ quartile: 1, color: P })
    expect(quartileColor(25, { higherIsBetter: false })).toMatchObject({ quartile: 2, color: A })
    expect(quartileColor(50, { higherIsBetter: false })).toMatchObject({ quartile: 3, color: W })
    expect(quartileColor(75, { higherIsBetter: false })).toMatchObject({ quartile: 4, color: N })
  })
})

describe('semanticCell', () => {
  it('is green for positive and red for negative values', () => {
    expect(semanticCell(5).color).toBe(P)
    expect(semanticCell(-5).color).toBe(N)
  })

  it('is neutral for zero and null', () => {
    expect(semanticCell(0).bg).toBe('rgba(255,255,255,0.04)')
    expect(semanticCell(0).color).toBe(theme.text.muted)
    expect(semanticCell(null).color).toBe(theme.text.muted)
    expect(semanticCell(undefined).bg).toBe(NEUTRAL_CELL.bg)
  })

  it('honours a zero override', () => {
    const zero = { bg: '#010101', fg: '#020202', color: '#030303' }
    expect(semanticCell(0, { zero })).toBe(zero)
  })
})
