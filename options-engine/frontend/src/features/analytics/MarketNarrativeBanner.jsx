import React, { useEffect } from 'react'
import useMarketStore from '../../stores/marketStore'
import useAnalyticsStore from '../../stores/analyticsStore'
import { fetchGex, fetchDealerPositioning } from '../../services/analyticsApi'
import { pollWhileVisible } from '../../utils/pollWhileVisible'
import { buildDealerNarrative } from './dealerNarrative'
import NarrativeBanner from './NarrativeBanner'

// The Dealer Intelligence workspace's top-of-page synthesis: needs both
// `gex` and `dealerPositioning` in the shared store. Before the workspace
// used tabs, all three underlying sections mounted simultaneously, so their
// own fetches populated the store as a side effect. Now that only the
// active tab's section is mounted, this banner can no longer rely on a
// sibling to have fetched anything — it runs its OWN independent poll of
// both endpoints so the narrative stays fresh regardless of which tab the
// trader is on. (GammaExposureSection/DealerPositioningSection keep their
// own identical polls unchanged for when their tab IS active — a small,
// bounded overlap, not the kind of platform-wide duplication Phase G2's
// shared-spot-poller targeted.)
export default function MarketNarrativeBanner() {
  const symbol = useMarketStore(s => s.symbol)
  const dp = useAnalyticsStore(s => s.dealerPositioning)
  const gex = useAnalyticsStore(s => s.gex)
  const setDealerPositioning = useAnalyticsStore(s => s.setDealerPositioning)
  const setGex = useAnalyticsStore(s => s.setGex)

  useEffect(() => {
    let cancelled = false
    const refresh = () => {
      fetchGex(symbol).then(d => { if (!cancelled) setGex(d) }).catch(() => {})
      fetchDealerPositioning(symbol).then(d => { if (!cancelled) setDealerPositioning(d) }).catch(() => {})
    }
    refresh()
    // Both gex and dealer-positioning are bound by the 180s
    // fetch_greeks_all/compute_eife_all cycle — 20s polling is ample
    // headroom without 36x oversampling.
    const stopPolling = pollWhileVisible(refresh, 20000)
    return () => { cancelled = true; stopPolling() }
  }, [symbol, setGex, setDealerPositioning])

  const narrative = buildDealerNarrative(dp, gex)
  if (!narrative) return null

  return (
    <NarrativeBanner
      title="Market Narrative"
      headline={narrative.headline}
      tone={narrative.tone}
      lines={[
        { tag: 'Why', text: narrative.why },
        { tag: 'Watch', text: narrative.watch },
        { tag: 'Invalidated if', text: narrative.invalidates, color: '#D69E2E' },
      ]}
    />
  )
}
