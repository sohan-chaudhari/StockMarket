import { describe, it, expect } from 'vitest'
import theme, { semanticColor, semanticBg } from './theme'

describe('semanticColor', () => {
  it('returns the positive colour for positive values', () => {
    expect(semanticColor(1)).toBe(theme.positive.base)
  })

  it('returns the negative colour for negative values', () => {
    expect(semanticColor(-1)).toBe(theme.negative.base)
  })

  it('returns the muted text colour for zero', () => {
    expect(semanticColor(0)).toBe(theme.text.muted)
  })

  it('respects a custom zero value', () => {
    expect(semanticColor(0, '#123456')).toBe('#123456')
  })
})

describe('semanticBg', () => {
  it('returns the positive soft background for positive values', () => {
    expect(semanticBg(1)).toBe(theme.positive.bgSoft)
  })

  it('returns the negative soft background for negative values', () => {
    expect(semanticBg(-1)).toBe(theme.negative.bgSoft)
  })

  it('returns the neutral background for zero', () => {
    expect(semanticBg(0)).toBe('rgba(255,255,255,0.04)')
  })
})

describe('theme.chartPalette', () => {
  it('exposes at least 8 colours', () => {
    expect(Array.isArray(theme.chartPalette)).toBe(true)
    expect(theme.chartPalette.length).toBeGreaterThanOrEqual(8)
  })
})
