import { describe, it, expect, beforeEach } from 'vitest'
import useMarketStore from '../stores/marketStore'

describe('marketStore', () => {
  beforeEach(() => {
    useMarketStore.getState().reset()
  })

  it('starts with default state', () => {
    const state = useMarketStore.getState()
    expect(state.nifty).toBe(0)
    expect(state.vix).toBe(0)
    expect(state.regime).toBe('LOADING')
    expect(state.streaming).toBe(true)
    expect(state.market_status).toBe('OPEN')
  })

  it('update merges data', () => {
    useMarketStore.getState().update({ nifty: 23100, vix: 14.5 })
    const state = useMarketStore.getState()
    expect(state.nifty).toBe(23100)
    expect(state.vix).toBe(14.5)
  })

  it('update does not overwrite unset fields', () => {
    useMarketStore.getState().update({ nifty: 23100 })
    const state = useMarketStore.getState()
    expect(state.nifty).toBe(23100)
    expect(state.vix).toBe(0) // unchanged from default
  })

  it('setGreeks replaces greeks array', () => {
    const greeks = [{ strike: 23100, delta: 0.5 }]
    useMarketStore.getState().setGreeks(greeks)
    expect(useMarketStore.getState().greeks).toEqual(greeks)
  })

  it('setGlobalMarkets replaces globalMarkets', () => {
    const data = { sp500: 5000, nasdaq: 17000 }
    useMarketStore.getState().setGlobalMarkets(data)
    expect(useMarketStore.getState().globalMarkets).toEqual(data)
  })

  it('setInstruments replaces instruments', () => {
    const data = { symbol: 'BANKNIFTY', supported: [], expiries: [] }
    useMarketStore.getState().setInstruments(data)
    expect(useMarketStore.getState().instruments).toEqual(data)
  })

  it('reset restores defaults', () => {
    useMarketStore.getState().update({ nifty: 99999, vix: 99 })
    useMarketStore.getState().reset()
    const state = useMarketStore.getState()
    expect(state.nifty).toBe(0)
    expect(state.vix).toBe(0)
    expect(state.regime).toBe('LOADING')
  })

  describe('patchGreeksLtp (SSE whole-chain premium deltas)', () => {
    const chain = [
      { token: '111', strike: 23600, optionType: 'CE', ltp: 80, oi: 1000 },
      { token: '222', strike: 23600, optionType: 'PE', ltp: 40, oi: 2000 },
    ]

    it('updates ltp/oi for matching tokens and marks the source WS', () => {
      useMarketStore.getState().setGreeks(chain)
      useMarketStore.getState().patchGreeksLtp([['111', 76.55, 1500]])
      const g = useMarketStore.getState().greeks
      expect(g[0].ltp).toBe(76.55)
      expect(g[0].oi).toBe(1500)
      expect(g[0].ltp_source).toBe('WS')
      expect(g[0].ltp_age_secs).toBe(0)
      // untouched row keeps its identity
      expect(g[1]).toBe(chain[1])
    })

    it('keeps the existing OI when the delta carries 0', () => {
      useMarketStore.getState().setGreeks(chain)
      useMarketStore.getState().patchGreeksLtp([['222', 39.5, 0]])
      expect(useMarketStore.getState().greeks[1].ltp).toBe(39.5)
      expect(useMarketStore.getState().greeks[1].oi).toBe(2000)
    })

    it('is a no-op when nothing matches or the payload is empty', () => {
      useMarketStore.getState().setGreeks(chain)
      const before = useMarketStore.getState().greeks
      useMarketStore.getState().patchGreeksLtp([['999', 1, 1]])
      useMarketStore.getState().patchGreeksLtp([])
      expect(useMarketStore.getState().greeks).toBe(before)
    })

    it('does not re-create rows whose price did not change', () => {
      useMarketStore.getState().setGreeks(chain)
      const before = useMarketStore.getState().greeks
      useMarketStore.getState().patchGreeksLtp([['111', 80, 1000]])
      expect(useMarketStore.getState().greeks).toBe(before)
    })
  })
})

describe('marketStore live premium patches', () => {
  beforeEach(() => {
    useMarketStore.getState().reset()
  })

  it('recomputes current_pnl_pct from the entry price', () => {
    useMarketStore.getState().update({ exit_strategy: { entry_price: 80, current_pnl_pct: 0 } })
    useMarketStore.getState().patchLivePremium(88)
    const es = useMarketStore.getState().exit_strategy
    expect(es.current_ltp).toBe(88)
    expect(es.current_pnl_pct).toBeCloseTo(10, 5)
  })

  it('ignores a missing entry price', () => {
    const before = useMarketStore.getState().exit_strategy
    useMarketStore.getState().patchLivePremium(88)
    expect(useMarketStore.getState().exit_strategy).toBe(before)
  })

  it('patches the Tuesday-decay premium for the matching strike only', () => {
    useMarketStore.getState().update({
      tuesday_decay_projection: {
        all_projections: [
          { strike: 23600, option_type: 'CE', current_premium: 80, tuesday_premium: 40, decay_amount: 40, decay_pct: 50 },
          { strike: 23700, option_type: 'CE', current_premium: 10, tuesday_premium: 5, decay_amount: 5, decay_pct: 50 },
        ],
      },
    })
    useMarketStore.getState().patchDecayPremiums(new Map([["23600|CE", 88]]))
    const rows = useMarketStore.getState().tuesday_decay_projection.all_projections
    expect(rows[0].current_premium).toBe(88)
    expect(rows[0].decay_amount).toBeCloseTo(48, 5)
    expect(rows[0].decay_pct).toBeCloseTo(54.5, 1)
    expect(rows[1].current_premium).toBe(10) // untouched
  })
})

