import { describe, it, expect } from 'vitest'
import { sectionSlug, metricAnchor, metricHelpHref, METRIC_HELP_KEYS } from './metricHelp'

/**
 * UX-034 — the metric → Methodology-anchor mapping. The anchors are derived from the real section
 * titles, so this test pins the slug function that both sides depend on: if a section is renamed,
 * the slug changes and this is where it is noticed.
 */

describe('sectionSlug', () => {
  it('slugifies the real Methodology section titles', () => {
    expect(sectionSlug('The pillars')).toBe('the-pillars')
    expect(sectionSlug('How a rating is driven')).toBe('how-a-rating-is-driven')
    expect(sectionSlug('Badge &amp; threshold bands')).toBe('badge-and-threshold-bands')
    expect(sectionSlug('What the quality tier is')).toBe('what-the-quality-tier-is')
    expect(sectionSlug('Forced distribution')).toBe('forced-distribution')
    expect(sectionSlug('Category weights')).toBe('category-weights')
  })

  it('is total — no input throws', () => {
    expect(sectionSlug(null)).toBe('')
    expect(sectionSlug('')).toBe('')
    expect(sectionSlug('  ---  ')).toBe('')
  })
})

describe('metricHelpHref', () => {
  it('links a risk metric to the pillars section', () => {
    expect(metricHelpHref('sharpe_3y')).toBe('/methodology#the-pillars')
    expect(metricHelpHref('max_drawdown')).toBe('/methodology#the-pillars')
  })

  it('links a return metric to the rating-drivers section', () => {
    expect(metricHelpHref('cagr_3y')).toBe('/methodology#how-a-rating-is-driven')
  })

  it('falls back to the methodology page for an unmapped metric', () => {
    expect(metricHelpHref('not_a_metric')).toBe('/methodology')
    expect(metricAnchor('not_a_metric')).toBeNull()
  })

  it('every mapped metric resolves to a non-empty anchor', () => {
    for (const key of METRIC_HELP_KEYS) {
      expect(metricAnchor(key), key).toBeTruthy()
      expect(metricHelpHref(key)).toMatch(/^\/methodology#[a-z0-9-]+$/)
    }
  })
})
