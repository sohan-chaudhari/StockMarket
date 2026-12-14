import { describe, it, expect } from 'vitest'
import { buildPeerByCode, quartileOfPercentile } from './comparePercentiles'

const comparison = {
  reference: {
    n_peers: 38,
    percentiles: {
      sharpe_3y: { A: 82.4, B: 44.1 },
      ter_percent: { A: 20.0 },
    },
  },
  funds: [
    { scheme_code: 'A', percentile_snapshot: { _engine: '1.23.0', _coverage: 1.0, cagr_1y: 60.0, sharpe_3y: 10.0, sortino_3y: 96.4 } },
    { scheme_code: 'B', percentile_snapshot: { sharpe_3y: 5.0 } },
  ],
}

describe('buildPeerByCode', () => {
  it('uses the cohort percentile and derives the quartile', () => {
    const map = buildPeerByCode(comparison)
    expect(map.A.byMetric.sharpe_3y.percentile).toBe(82.4)
    expect(map.A.byMetric.sharpe_3y.quartile).toBe(1)
    expect(map.A.byMetric.sharpe_3y.source).toBe('cohort')
    expect(map.B.byMetric.sharpe_3y.quartile).toBe(3)
  })

  it('fills metrics the live cohort could not rank from the engine snapshot', () => {
    const map = buildPeerByCode(comparison)
    expect(map.A.byMetric.sortino_3y.percentile).toBe(96.4)
    expect(map.A.byMetric.sortino_3y.source).toBe('engine_snapshot')
    expect(map.A.byMetric.cagr_1y.percentile).toBe(60.0)
  })

  it('lets the live cohort percentile win over the snapshot', () => {
    const map = buildPeerByCode(comparison)
    // snapshot says 10.0 for sharpe_3y, cohort says 82.4 → cohort wins
    expect(map.A.byMetric.sharpe_3y.percentile).toBe(82.4)
  })

  it('ignores engine bookkeeping keys', () => {
    const map = buildPeerByCode(comparison)
    expect(map.A.byMetric._engine).toBeUndefined()
    expect(map.A.byMetric._coverage).toBeUndefined()
  })

  it('merges peer-analysis rank detail on top', () => {
    const map = buildPeerByCode(comparison, {
      A: { byMetric: { sharpe_3y: { percentile: 82.4, category_rank: 7, n_peers: 38 } } },
    })
    expect(map.A.byMetric.sharpe_3y.category_rank).toBe(7)
  })

  it('returns nothing rather than inventing percentiles', () => {
    expect(buildPeerByCode({ funds: [] })).toEqual({})
    expect(buildPeerByCode(undefined)).toEqual({})
  })

  it('quartileOfPercentile maps the band edges', () => {
    expect(quartileOfPercentile(75)).toBe(1)
    expect(quartileOfPercentile(50)).toBe(2)
    expect(quartileOfPercentile(25)).toBe(3)
    expect(quartileOfPercentile(24.9)).toBe(4)
    expect(quartileOfPercentile(null)).toBeNull()
  })
})
