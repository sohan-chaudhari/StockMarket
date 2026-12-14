import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { reasonText } from '../components/ui/Provenance'

/**
 * TB-05 / IS-04 guards — the UI half of the provenance contract.
 *
 * `routes_analytics.py` stamps every analytics GET with
 *   provenance: { served_at, source, live, as_of, age_secs, stale, missing_reason }
 * (proven by tests/backend/test_analytics_provenance.py). These pin the UI side so the
 * data age cannot silently stop being shown, and a missing value cannot go back to
 * being an unexplained dash.
 */

const SRC = resolve(process.cwd(), 'src')
const read = (p) => readFileSync(resolve(SRC, p), 'utf8')

describe('the provenance components render what the backend sends', () => {
  const prov = read('components/ui/Provenance.jsx')

  it('AsOf announces staleness, not just colours it', () => {
    expect(prov).toContain('export function AsOf')
    expect(prov).toContain('role="status"')
    expect(prov).toContain('aria-live="polite"')
    expect(prov).toContain('stale')
  })

  it('DataUnavailable only explains itself when a reason exists', () => {
    expect(prov).toContain('export function DataUnavailable')
    // the reason comes from the payload; nothing is invented client-side
    expect(prov).toContain('reasonText')
    expect(prov).toContain('title={text || undefined}')
  })

  it('every backend reason code maps to a sentence', () => {
    for (const code of ['cold_cache', 'no_data', 'upstream_unavailable']) {
      expect(reasonText(code), code).toBeTruthy()
      expect(reasonText(code), code).not.toContain('undefined')
    }
    expect(reasonText(null)).toBeNull()
  })
})

describe('the panels actually show data age (IS-04)', () => {
  // S7 (live audit 2026-10-30): data age is stated ONCE per page, by the page
  // header, which is fed by the provenance bus from the most recent analytics
  // response. Individual panels used to repeat it, so the chain page printed
  // "Data as of …" and "Chain as of …" — both of them "unknown time" outside
  // market hours. Panel-level consoles therefore no longer render <AsOf>.
  const consoleLevelPages = [
    'features/analytics/sections/FlowSection.jsx',
    'features/analytics/sections/OIHeatmapSection.jsx',
    'features/analytics/sections/GammaExposureSection.jsx',
  ]
  for (const file of consoleLevelPages) {
    it(`${file.split('/').pop()} renders <AsOf> with its payload's provenance`, () => {
      const src = read(file)
      expect(src).toContain('<AsOf')
      expect(src).toContain('provenance')
    })
  }

  it('the page header owns the one data-age line', () => {
    const dash = read('features/analytics/AnalyticsDashboard.jsx')
    expect(dash).toContain('<AsOf provenance={provenance}')
  })

  it('the chain does not print a second copy of the same sentence', () => {
    const chain = read('features/analytics/sections/ChainAnalyticsSection.jsx')
    expect(chain).not.toContain('<AsOf')
  })
})

describe('missing values explain themselves in tables (TB-05)', () => {
  it('DataTable accepts a reason and passes it to the cell + empty state', () => {
    const table = read('components/ui/DataTable.jsx')
    expect(table).toContain('unavailableReason')
    expect(table).toContain('<DataUnavailable reason={unavailableReason} />')
    expect(table).toContain('reasonText(unavailableReason)')
  })

  it('the screener passes the reason through from the response', () => {
    expect(read('features/analytics/sections/ScreenerSection.jsx')).toContain(
      'unavailableReason={results.provenance?.missing_reason}',
    )
  })

  it('the analytics wrapper forwards it too', () => {
    expect(read('features/analytics/StrikeDataTable.jsx')).toContain('unavailableReason={unavailableReason}')
  })
})
