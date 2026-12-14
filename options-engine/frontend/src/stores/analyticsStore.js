import { create } from 'zustand'

const useAnalyticsStore = create((set) => ({
  gex: null,
  dex: null,
  vex: null,
  charm: null,
  flow: null,
  dealerPositioning: null,
  expectedMove: null,
  liquidity: null,
  ivRank: null,
  fiiDii: null,
  volSurface: null,
  oiHeatmap: null,
  chainAnalytics: null,
  screenerResults: null,
  multiStrikeOi: null,
  strategyTemplates: [],
  savedStrategies: [],
  strategyPreview: null,
  loading: false,
  error: null,

  setGex: (gex) => set({ gex }),
  setDex: (dex) => set({ dex }),
  setVex: (vex) => set({ vex }),
  setCharm: (charm) => set({ charm }),
  setFlow: (flow) => set({ flow }),
  setDealerPositioning: (dealerPositioning) => set({ dealerPositioning }),
  setExpectedMove: (expectedMove) => set({ expectedMove }),
  setLiquidity: (liquidity) => set({ liquidity }),
  setIvRank: (ivRank) => set({ ivRank }),
  setFiiDii: (fiiDii) => set({ fiiDii }),
  setVolSurface: (volSurface) => set({ volSurface }),
  setOiHeatmap: (oiHeatmap) => set({ oiHeatmap }),
  setChainAnalytics: (chainAnalytics) => set({ chainAnalytics }),
  // 2026-11-03: the Option Chain page polled /api/analytics/chain-analytics
  // every 20 s, so premiums stepped every 20 s even though the server was
  // tick-live. Apply the SSE chain deltas ([token, ltp, oi]) to the table rows.
  patchChainLtp: (updates) => set((state) => {
    const chain = state.chainAnalytics
    if (!chain || !Array.isArray(chain.rows) || !updates || !updates.length) return {}
    const byToken = new Map()
    for (const u of updates) {
      if (Array.isArray(u) && u.length >= 2) byToken.set(String(u[0]), u)
    }
    if (!byToken.size) return {}
    let changed = false
    const rows = chain.rows.map((row) => {
      const hit = byToken.get(String(row.token))
      if (!hit) return row
      const ltp = hit[1]
      const oi = hit[2]
      const nextOi = (oi === undefined || oi === null || oi === 0) ? row.oi : oi
      if (row.ltp === ltp && row.oi === nextOi) return row
      changed = true
      const next = { ...row, ltp, oi: nextOi }
      // keep the derived split consistent with the new premium
      if (typeof next.intrinsic_value === 'number') {
        next.time_value = Math.max(0, Math.round((ltp - next.intrinsic_value) * 100) / 100)
      }
      return next
    })
    return changed ? { chainAnalytics: { ...chain, rows } } : {}
  }),
  setScreenerResults: (screenerResults) => set({ screenerResults }),
  setMultiStrikeOi: (multiStrikeOi) => set({ multiStrikeOi }),
  setStrategyTemplates: (strategyTemplates) => set({ strategyTemplates }),
  setSavedStrategies: (savedStrategies) => set({ savedStrategies }),
  setStrategyPreview: (strategyPreview) => set({ strategyPreview }),
  setLoading: (loading) => set({ loading }),
  setError: (error) => set({ error }),
}))

export default useAnalyticsStore
