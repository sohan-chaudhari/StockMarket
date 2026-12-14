import { describe, it, expect } from 'vitest'
import { getLatest, reportProvenance, subscribeProvenance } from '../utils/provenanceBus'

/**
 * IS-04 plumbing: one report from the API client, one subscriber in the shell, so every
 * analytics view can state its data age without a per-section hand-off.
 */
describe('provenance bus', () => {
  it('starts empty', () => {
    expect(getLatest().provenance).toBeNull()
  })

  it('reports the latest provenance with its source', () => {
    reportProvenance('/api/analytics/gex/NIFTY', { age_secs: 12, stale: false, as_of: '2026-10-29T04:00:00Z' })
    const { provenance, source } = getLatest()
    expect(provenance.age_secs).toBe(12)
    expect(source).toBe('/api/analytics/gex/NIFTY')
  })

  it('ignores a response without provenance', () => {
    const before = getLatest().provenance
    reportProvenance('/api/analytics/other', null)
    expect(getLatest().provenance).toBe(before)
  })

  it('notifies subscribers and survives a throwing listener', () => {
    let seen = null
    const unsubscribe = subscribeProvenance((p) => { seen = p })
    reportProvenance('/api/analytics/chain/NIFTY', { age_secs: 3, stale: false })
    expect(seen.age_secs).toBe(3)
    unsubscribe()

    const boom = subscribeProvenance(() => { throw new Error('listener bug') })
    expect(() => reportProvenance('/api/analytics/chain/NIFTY', { age_secs: 4, stale: false })).not.toThrow()
    boom()
    expect(getLatest().provenance.age_secs).toBe(4)
  })
})
