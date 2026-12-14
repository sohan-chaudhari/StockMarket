import { create } from 'zustand'

const useSignalStore = create((set, get) => ({
  latest: {},
  history: [],
  options_smc: {},
  index_ohlc: [],
  // 2026-11-03: bumped only when a BATCH (history) merge happens, so the chart
  // knows to re-setData. Same-length refreshes used to be skipped by the
  // chart's fast path, so backfilled middle bars never reached the screen.
  index_ohlc_rev: 0,
  index_smc: {}, global_smc: {},
  alphaMetrics: [],

  update: (data) => set((state) => ({ ...state, ...data })),
  setAlphaMetrics: (d) => set({ alphaMetrics: d }),

  // 2026-11-03: keep the Model State premium tile live. The SSE chain delta
  // carries the tick for the displayed strike; /api/signals only refreshes
  // every ~3 s.
  patchLivePremium: (ltp) => set((state) => {
    const latest = state.latest
    const top = latest && latest.top_opportunity
    if (!top || typeof ltp !== 'number' || !(ltp > 0)) return {}
    if (Number(top.ltp) === ltp) return {}
    const pp = latest.price_provenance || {}
    return {
      latest: {
        ...latest,
        top_opportunity: { ...top, ltp, ltp_source: 'WS', ltp_age_secs: 0 },
        price_provenance: {
          ...pp,
          entry_price: ltp,
          entry_price_source: 'WS',
          entry_price_age_secs: 0,
        },
      },
    }
  }),

  mergeIndexOhlc: (incoming) => set((state) => {
    const existing = state.index_ohlc || []
    const rev = (state.index_ohlc_rev || 0) + 1
    if (existing.length === 0) return { index_ohlc: incoming || [], index_ohlc_rev: rev }
    if (!incoming || incoming.length === 0) return {}

    // SSE single-candle: replace last candle in-place (SSE is always authoritative)
    if (incoming.length === 1) {
      const t = Math.floor(new Date(incoming[0].time).getTime() / 1000)
      const lastT = Math.floor(new Date(existing[existing.length - 1].time).getTime() / 1000)
      console.log('[TRACE:F9] mergeIndexOhlc SSE — t:', t, 'lastT:', lastT, 'match:', t === lastT, 'trace_id:', incoming[0]?.trace_id, 'close:', incoming[0]?.close, 'open:', incoming[0]?.open, 'time:', incoming[0]?.time)
      if (!isNaN(t) && !isNaN(lastT)) {
        if (t === lastT) {
          const updated = [...existing]
          updated[updated.length - 1] = incoming[0]
          return { index_ohlc: updated }
        }
        if (t > lastT) {
          return { index_ohlc: [...existing, incoming[0]].slice(-10000) }
        }
      }
      return {}
    }

    // REST batch: smart merge — update ALL closed candles from REST with finalized values,
    // append newer candles, but avoid overwriting the current active live candle to preserve SSE ticks.
    const firstExistingTime = Math.floor(new Date(existing[0].time).getTime() / 1000)
    const lastExistingTime = Math.floor(
      new Date(existing[existing.length - 1].time).getTime() / 1000
    )

    if (isNaN(firstExistingTime) || isNaN(lastExistingTime)) {
      const map = new Map()
      for (const c of [...existing, ...incoming]) {
        const t = Math.floor(new Date(c.time).getTime() / 1000)
        if (!isNaN(t)) map.set(t, c)
      }
      return { index_ohlc: Array.from(map.values()).sort((a, b) => new Date(a.time) - new Date(b.time)).slice(-10000) }
    }

    const map = new Map()
    for (const c of existing) {
      const t = Math.floor(new Date(c.time).getTime() / 1000)
      if (!isNaN(t)) map.set(t, c)
    }

    for (const c of incoming) {
      const t = Math.floor(new Date(c.time).getTime() / 1000)
      if (isNaN(t)) continue

      // Exclude candles older than the first existing candle to keep the history
      // start from creeping backwards — but only on a *refresh* of a history we
      // already hold. When the incoming payload is much larger than what we have,
      // it is a bootstrap (after a restart / reload) and must be merged whole;
      // otherwise the chart ends up with a handful of bars and a big gap.
      const isBootstrap = incoming.length > existing.length * 1.5
      if (!isBootstrap && existing.length >= 100 && t < firstExistingTime) continue

      const isLastIncoming = c === incoming[incoming.length - 1]

      if (isLastIncoming) {
        // Active candle: only append it if strictly new; do not overwrite existing to avoid clobbering live SSE ticks
        if (!map.has(t)) {
          map.set(t, c)
        }
      } else {
        // Closed / finalized candle: overwrite/add directly from REST batch
        map.set(t, c)
      }
    }

    const merged = Array.from(map.values())
    merged.sort((a, b) => new Date(a.time) - new Date(b.time))
    return { index_ohlc: merged.slice(-10000), index_ohlc_rev: rev }
  }),

  reset: () => set({ latest: {}, history: [], options_smc: {}, index_ohlc: [], index_ohlc_rev: 0, index_smc: {}, global_smc: {} }),
}))

export default useSignalStore
