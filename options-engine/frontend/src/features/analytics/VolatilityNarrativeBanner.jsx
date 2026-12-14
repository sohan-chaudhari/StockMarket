import React, { useEffect } from 'react'
import useMarketStore from '../../stores/marketStore'
import useAnalyticsStore from '../../stores/analyticsStore'
import { fetchIvRank, fetchVolSurface, fetchExpectedMove, fetchLiquidity } from '../../services/analyticsApi'
import { pollWhileVisible } from '../../utils/pollWhileVisible'
import { buildVolatilityNarrative } from './volatilityNarrative'
import NarrativeBanner from './NarrativeBanner'

// Volatility Regime workspace's top-of-page synthesis — see
// volatilityNarrative.js for the IV-level vs. term-structure-shape
// cross-check. Runs its own independent poll of all four sources, same
// reasoning as MarketNarrativeBanner/FlowNarrativeBanner: now that the
// workspace shows one tab at a time, this banner can't rely on a sibling
// section having fetched anything. Vol Surface is polled on its own 30s
// cadence (matching VolSurfaceSection's own interval) since it's a heavier,
// less time-sensitive computation than the others.
export default function VolatilityNarrativeBanner() {
  const symbol = useMarketStore(s => s.symbol)
  const ivRank = useAnalyticsStore(s => s.ivRank)
  const volSurface = useAnalyticsStore(s => s.volSurface)
  const expectedMove = useAnalyticsStore(s => s.expectedMove)
  const liquidity = useAnalyticsStore(s => s.liquidity)
  const setIvRank = useAnalyticsStore(s => s.setIvRank)
  const setVolSurface = useAnalyticsStore(s => s.setVolSurface)
  const setExpectedMove = useAnalyticsStore(s => s.setExpectedMove)
  const setLiquidity = useAnalyticsStore(s => s.setLiquidity)

  useEffect(() => {
    let cancelled = false
    const refresh = () => {
      fetchIvRank(symbol).then(d => { if (!cancelled) setIvRank(d) }).catch(() => {})
      fetchExpectedMove(symbol).then(d => { if (!cancelled) setExpectedMove(d) }).catch(() => {})
      fetchLiquidity(symbol).then(d => { if (!cancelled) setLiquidity(d) }).catch(() => {})
    }
    refresh()
    // ivRank/expectedMove/liquidity are all bound by the 60-180s VIX/greeks
    // cycle — 20s polling is ample headroom without 12-36x oversampling.
    const stopPolling = pollWhileVisible(refresh, 20000)
    return () => { cancelled = true; stopPolling() }
  }, [symbol, setIvRank, setExpectedMove, setLiquidity])

  useEffect(() => {
    let cancelled = false
    const refreshSurface = () => {
      fetchVolSurface(symbol).then(d => { if (!cancelled) setVolSurface(d) }).catch(() => {})
    }
    refreshSurface()
    // Matches VolSurfaceSection's own cadence (backend recomputes every
    // 1800s/30min via compute_vol_surface — 120s still gives 15x headroom).
    const stopPolling = pollWhileVisible(refreshSurface, 120000)
    return () => { cancelled = true; stopPolling() }
  }, [symbol, setVolSurface])

  const narrative = buildVolatilityNarrative(ivRank, volSurface, expectedMove, liquidity)
  if (!narrative) return null

  return (
    <NarrativeBanner
      title="Volatility Narrative"
      headline={narrative.headline}
      tone={narrative.tone}
      lines={[
        { tag: 'Why', text: narrative.why },
        { tag: 'Term Structure', text: narrative.termStructure },
        { tag: 'Watch', text: narrative.watch },
        { tag: 'Liquidity', text: narrative.liquidityNote, color: '#D69E2E' },
      ]}
    />
  )
}
