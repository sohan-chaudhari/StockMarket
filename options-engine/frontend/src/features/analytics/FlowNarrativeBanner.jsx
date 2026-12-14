import React, { useEffect } from 'react'
import useMarketStore from '../../stores/marketStore'
import useAnalyticsStore from '../../stores/analyticsStore'
import { fetchFlow, fetchOiHeatmap, fetchFiiDii } from '../../services/analyticsApi'
import { pollWhileVisible } from '../../utils/pollWhileVisible'
import { buildFlowNarrative } from './flowNarrative'
import NarrativeBanner from './NarrativeBanner'

// Flow & Buildup workspace's top-of-page synthesis — see flowNarrative.js
// for the relationship-layer logic (Flow vs OI Heatmap vs FII/DII
// cross-checks). Runs its own independent poll of all three sources, same
// reasoning as MarketNarrativeBanner: now that the workspace shows one tab
// at a time instead of all four sections at once, this banner can't rely on
// a sibling section having fetched anything.
export default function FlowNarrativeBanner() {
  const symbol = useMarketStore(s => s.symbol)
  const flow = useAnalyticsStore(s => s.flow)
  const oiHeatmap = useAnalyticsStore(s => s.oiHeatmap)
  const fiiDii = useAnalyticsStore(s => s.fiiDii)
  const setFlow = useAnalyticsStore(s => s.setFlow)
  const setOiHeatmap = useAnalyticsStore(s => s.setOiHeatmap)
  const setFiiDii = useAnalyticsStore(s => s.setFiiDii)

  useEffect(() => {
    let cancelled = false
    const refresh = () => {
      fetchFlow(symbol).then(d => { if (!cancelled) setFlow(d) }).catch(() => {})
      fetchOiHeatmap(symbol).then(d => { if (!cancelled) setOiHeatmap(d) }).catch(() => {})
    }
    refresh()
    // Backend only recomputes flow/OI-heatmap every ~120s (fetch_historical_all
    // job) — 20s polling gives headroom without 24x oversampling.
    const stopPolling = pollWhileVisible(refresh, 20000)
    return () => { cancelled = true; stopPolling() }
  }, [symbol, setFlow, setOiHeatmap])

  // FII/DII refreshes once an hour on the backend (fii_dii_fetch job, 3600s)
  // — split into its own slower interval instead of riding the 20s flow/OI
  // poll above, which was making this 720x oversampled at the old 5s cadence.
  useEffect(() => {
    let cancelled = false
    const refreshFiiDii = () => {
      fetchFiiDii().then(d => { if (!cancelled) setFiiDii(d) }).catch(() => {})
    }
    refreshFiiDii()
    const stopPolling = pollWhileVisible(refreshFiiDii, 120000)
    return () => { cancelled = true; stopPolling() }
  }, [setFiiDii])

  const narrative = buildFlowNarrative(flow, oiHeatmap, fiiDii)
  if (!narrative) return null

  return (
    <NarrativeBanner
      title="Flow Narrative"
      headline={narrative.headline}
      tone={narrative.tone}
      lines={[
        { tag: 'Watch', text: narrative.watch },
        { tag: 'Confirms', text: narrative.confirms },
        { tag: 'Institutional', text: narrative.institutional },
      ]}
    />
  )
}
