import { describe, it, expect } from 'vitest'
import {
  SLEEVE_COLORS, SLEEVE_LINE_COLORS, sleeveColor, sleeveLineColor, SLEEVE_ORDER,
} from './recommendColors'

/** WCAG relative luminance of a #rrggbb colour. */
function luminance(hex) {
  const v = hex.replace('#', '')
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(v.slice(i, i + 2), 16) / 255)
  const lin = [r, g, b].map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4))
  return 0.2126 * lin[0] + 0.7152 * lin[1] + 0.0722 * lin[2]
}

function contrast(a, b) {
  const [l1, l2] = [luminance(a), luminance(b)].sort((x, y) => y - x)
  return (l1 + 0.05) / (l2 + 0.05)
}

describe('sleeve palette', () => {
  it('covers every sleeve in the order list', () => {
    for (const s of SLEEVE_ORDER) {
      expect(SLEEVE_COLORS[s]).toMatch(/^#[0-9A-Fa-f]{6}$/)
      expect(SLEEVE_LINE_COLORS[s]).toMatch(/^#[0-9A-Fa-f]{6}$/)
    }
  })

  it('deep fills still carry the light labels (>= 3:1 with #F1F5F9)', () => {
    // The 100% stacked bar labels are light text on the fill colour. A "deep,
    // premium" fill must not go so dark that the label disappears.
    for (const s of SLEEVE_ORDER) {
      expect(contrast(SLEEVE_COLORS[s], '#F1F5F9')).toBeGreaterThanOrEqual(3)
    }
  })

  it('fills are distinct from one another', () => {
    const fills = SLEEVE_ORDER.map((s) => SLEEVE_COLORS[s])
    expect(new Set(fills).size).toBe(fills.length)
  })

  it('line colours are lighter than the fills, for thin marks on dark', () => {
    for (const s of SLEEVE_ORDER) {
      expect(luminance(SLEEVE_LINE_COLORS[s])).toBeGreaterThan(luminance(SLEEVE_COLORS[s]))
    }
  })

  it('falls back to other for an unknown sleeve', () => {
    expect(sleeveColor('nope')).toBe(SLEEVE_COLORS.other)
    expect(sleeveLineColor('nope')).toBe(SLEEVE_LINE_COLORS.other)
  })
})
