import { create } from 'zustand'

const useMarketStore = create((set) => ({
  symbol: 'NIFTY',
  nifty: 0, vix: 0, regime: 'LOADING', change: 0, change_pct: 0,
  active_expiry: '--',
  signal_tier: 'NONE', confidence: 0, adaptive_threshold: 0, execution_progress: [],
  breakdown: {}, entry_prices: {}, exit_strategy: {}, key_levels: {},
  institutional_flow: {}, fii_data: {}, oi_microstructure: {}, eife_data: {},
  greeks: [], globalMarkets: {},
  instruments: { symbol: 'NIFTY', supported: [], expiries: [] },
  streaming: true, market_status: 'OPEN', greeks_status: 'INIT',
  lastTickAt: 0,
  trend_strength: 'NONE', is_confirmed: false, adx_15m: 0, adx_5m: 0,
  exhaustion: {}, vix_context: {}, trade_type: null, strike_distance: null,
  tuesday_decay_projection: null, gift_nifty_ltp: 0,
  flow_history: [],
  flowHistoryLoading: false,

  update: (data) => set((state) => {
    if (data.eife_data && Object.keys(data.eife_data).length === 0 && state.eife_data && Object.keys(state.eife_data).length > 0) {
      data = { ...data, eife_data: state.eife_data }
    }
    return { ...state, ...data }
  }),
  setSymbol: (s) => set({ symbol: s }),
  setGreeks: (g) => set({ greeks: g }),
  // 2026-11-03: the Model State "Last Traded Price" is derived from
  // exit_strategy.entry_price × (1 + current_pnl_pct/100). Feed it the live
  // premium so the tile moves with the tick instead of the 3s status poll.
  patchLivePremium: (ltp) => set((state) => {
    if (typeof ltp !== 'number' || !(ltp > 0)) return {}
    const es = state.exit_strategy || {}
    const entry = Number(es.entry_price)
    if (!(entry > 0)) return {}
    const pct = ((ltp - entry) / entry) * 100
    if (Math.abs(Number(es.current_pnl_pct || 0) - pct) < 0.005) return {}
    return { exit_strategy: { ...es, current_pnl_pct: pct, current_ltp: ltp } }
  }),
  // …and the Tuesday-decay table's "Premium Value" column. One pass over the
  // rows per SSE frame (the caller hands us a "strike|type" → ltp map).
  patchDecayPremiums: (byStrikeType) => set((state) => {
    const proj = state.tuesday_decay_projection
    const rows = proj && proj.all_projections
    if (!Array.isArray(rows) || !rows.length || !byStrikeType || !byStrikeType.size) return {}
    let changed = false
    const next = rows.map((row) => {
      const ltp = byStrikeType.get(`${Number(row.strike)}|${row.option_type}`)
      if (ltp === undefined || !(ltp > 0) || Number(row.current_premium) === ltp) return row
      const tuesday = Number(row.tuesday_premium || 0)
      const decayAmount = tuesday > 0 ? ltp - tuesday : Number(row.decay_amount || 0)
      const decayPct = ltp > 0 ? (decayAmount / ltp) * 100 : Number(row.decay_pct || 0)
      changed = true
      return {
        ...row,
        current_premium: ltp,
        decay_amount: Math.round(decayAmount * 100) / 100,
        decay_pct: Math.round(decayPct * 10) / 10,
      }
    })
    return changed ? { tuesday_decay_projection: { ...proj, all_projections: next } } : {}
  }),
  // 2026-11-03: apply websocket premium deltas ([[token, ltp, oi], ...]) to the
  // option chain without waiting for the next REST poll. Returns the previous
  // state untouched when nothing matched, so quiet cycles cost no re-render.
  patchGreeksLtp: (updates) => set((state) => {
    if (!updates || !updates.length || !state.greeks || !state.greeks.length) return {}
    const byToken = new Map()
    for (const u of updates) {
      if (!Array.isArray(u) || u.length < 2) continue
      byToken.set(String(u[0]), u)
    }
    if (!byToken.size) return {}
    let changed = false
    const greeks = state.greeks.map((row) => {
      const hit = byToken.get(String(row.token))
      if (!hit) return row
      const ltp = hit[1]
      const oi = hit[2]
      const nextOi = (oi === undefined || oi === null || oi === 0) ? row.oi : oi
      if (row.ltp === ltp && row.oi === nextOi) return row
      changed = true
      return { ...row, ltp, oi: nextOi, ltp_source: 'WS', ltp_age_secs: 0, websocket_updated: true }
    })
    return changed ? { greeks } : {}
  }),
  setGlobalMarkets: (d) => set({ globalMarkets: d }),
  setInstruments: (d) => set({ instruments: d }),
  reset: () => set({
    nifty: 0, vix: 0, regime: 'LOADING', change: 0, change_pct: 0,
    active_expiry: '--',
    symbol: 'NIFTY',
    signal_tier: 'NONE', confidence: 0, adaptive_threshold: 0, execution_progress: [],
    breakdown: {}, entry_prices: {}, exit_strategy: {}, key_levels: {},
    institutional_flow: {}, fii_data: {}, oi_microstructure: {}, eife_data: {},
    greeks: [], globalMarkets: {},
    instruments: { symbol: 'NIFTY', supported: [], expiries: [] },
    streaming: true, market_status: 'OPEN', greeks_status: 'INIT',
    trend_strength: 'NONE', is_confirmed: false, adx_15m: 0, adx_5m: 0,
    exhaustion: {}, vix_context: {}, trade_type: null, strike_distance: null,
    tuesday_decay_projection: null, gift_nifty_ltp: 0,
  flow_history: [],
  flowHistoryLoading: false,
  }),
}))

export default useMarketStore
