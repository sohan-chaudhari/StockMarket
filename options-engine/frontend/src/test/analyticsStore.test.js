import { describe, it, expect, beforeEach } from 'vitest'
import useAnalyticsStore from '../stores/analyticsStore'

function seed() {
  useAnalyticsStore.setState({
    chainAnalytics: {
      spot: 23610,
      rows: [
        { strike: 23600, option_type: 'CE', token: '111', ltp: 80, oi: 1000, intrinsic_value: 10, time_value: 70 },
        { strike: 23600, option_type: 'PE', token: '222', ltp: 40, oi: 2000, intrinsic_value: 0, time_value: 40 },
        { strike: 23650, option_type: 'CE', token: '333', ltp: 50, oi: 500, intrinsic_value: 0, time_value: 50 },
      ],
      strike_pcr: [],
    },
  })
}

describe('analyticsStore.patchChainLtp', () => {
  beforeEach(seed)

  it('patches ltp and oi for the matching token only', () => {
    useAnalyticsStore.getState().patchChainLtp([['111', 76.55, 1500]])
    const rows = useAnalyticsStore.getState().chainAnalytics.rows
    expect(rows[0].ltp).toBe(76.55)
    expect(rows[0].oi).toBe(1500)
    expect(rows[1].ltp).toBe(40)
  })

  it('recomputes time value against the intrinsic value', () => {
    useAnalyticsStore.getState().patchChainLtp([['111', 25, 0]])
    const row = useAnalyticsStore.getState().chainAnalytics.rows[0]
    expect(row.time_value).toBe(15)
    expect(row.oi).toBe(1000) // oi=0 in the delta keeps the previous OI
  })

  it('never goes negative on time value', () => {
    useAnalyticsStore.getState().patchChainLtp([['111', 5, 0]])
    expect(useAnalyticsStore.getState().chainAnalytics.rows[0].time_value).toBe(0)
  })

  it('is a no-op when nothing matches or the payload is empty', () => {
    const before = useAnalyticsStore.getState().chainAnalytics
    useAnalyticsStore.getState().patchChainLtp([['999', 1, 1]])
    useAnalyticsStore.getState().patchChainLtp([])
    expect(useAnalyticsStore.getState().chainAnalytics).toBe(before)
  })

  it('does not re-create rows whose price did not change', () => {
    const before = useAnalyticsStore.getState().chainAnalytics
    useAnalyticsStore.getState().patchChainLtp([['111', 80, 1000]])
    expect(useAnalyticsStore.getState().chainAnalytics).toBe(before)
  })

  it('survives a null chain (page not opened yet)', () => {
    useAnalyticsStore.setState({ chainAnalytics: null })
    expect(() => useAnalyticsStore.getState().patchChainLtp([['111', 1, 1]])).not.toThrow()
  })
})
