import { describe, it, expect } from 'vitest'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join, resolve } from 'node:path'

/**
 * Metric-hierarchy guard (CP-04 / VR-02).
 *
 * The audit's §10 hierarchy has one rule that is easy to break and invisible in
 * review: **one hero number per view**. A `hero` tile is the page's decisive
 * figure at the hero type size; two of them means the page has no anchor at all,
 * which is exactly the state the audit found (everything at one weight).
 *
 * These guards are cheap, source-level and deterministic, so they catch the
 * regression at the moment someone adds a second `hero` rather than at the next
 * visual audit.
 */

const SRC = resolve(process.cwd(), 'src')

function walk(dir, out = []) {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry)
    if (statSync(full).isDirectory()) {
      if (entry === 'node_modules' || entry === 'dist') continue
      walk(full, out)
    } else if (entry.endsWith('.jsx') && !/\.test\.jsx$/.test(entry)) {
      out.push({ rel: full.slice(SRC.length + 1).replace(/\\/g, '/'), text: readFileSync(full, 'utf8') })
    }
  }
  return out
}

function stripComments(src) {
  return src
    .replace(/\{\/\*[\s\S]*?\*\/\}/g, '')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '')
}

const COMPONENTS = walk(SRC).filter((f) => /features\/(analytics|eife|model-state|microstructure|convexity|opportunity-map|market-context)/.test(f.rel))

describe('metric hierarchy', () => {
  it('no view renders more than one hero metric', () => {
    const offenders = []
    for (const { rel, text } of COMPONENTS) {
      const count = (stripComments(text).match(/(?<![\w-])hero(?=[\s/>}])/g) || []).length
      if (count > 1) offenders.push(`${rel}: ${count} hero tiles`)
    }
    expect(offenders).toEqual([])
  })

  it('found the component tree it is scanning (a guard on the guard)', () => {
    expect(COMPONENTS.length).toBeGreaterThan(50)
    expect(COMPONENTS.some((f) => f.rel.endsWith('GammaExposureSection.jsx'))).toBe(true)
  })

  it('there is exactly one Metric implementation, and analytics re-exports it', () => {
    // U-10: AnalyticsMetric's value fallback disagreed with the type-scale token.
    // Two implementations is how that happened, so the analytics module is now a
    // re-export rather than a second component.
    const metric = readFileSync(join(SRC, 'components/ui/Metric.jsx'), 'utf8')
    expect(metric).toContain('export function Metric')
    expect(metric).toContain('export function MetricGrid')

    const analyticsMetric = readFileSync(join(SRC, 'features/analytics/AnalyticsMetric.jsx'), 'utf8')
    expect(analyticsMetric).toContain("from '../../components/ui/Metric'")
    expect(analyticsMetric).not.toContain('<div')
  })

  it('the metric tile consumes the type-scale tokens, not literals', () => {
    const metric = readFileSync(join(SRC, 'components/ui/Metric.jsx'), 'utf8')
    expect(metric).toContain('var(--type-label)')
    expect(metric).toContain('var(--type-metric)')
    expect(metric).toContain('var(--type-hero)')
    // A hand-picked size is exactly what CP-04 removed.
    expect(metric).not.toMatch(/fontSize:\s*'[0-9.]+rem'/)
    expect(metric).toContain('tabular-nums')
  })
})
