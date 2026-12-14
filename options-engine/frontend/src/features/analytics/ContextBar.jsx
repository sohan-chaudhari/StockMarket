import React, { useEffect, useState } from 'react'
import useMarketStore from '../../stores/marketStore'
import { fetchIvRank, fetchExpiryCalendar } from '../../services/analyticsApi'
import useSharedSpot from './useSharedSpot'
import { pollWhileVisible } from '../../utils/pollWhileVisible'
import MetricHelp from '../../components/ui/MetricHelp'

// Persistent, always-visible market context — the #2 finding from the
// institutional UX audit: a trader should never lose track of "where am I"
// (symbol/spot/vol/expiry) while scanning the analytics pages. Spot now comes
// from the shared spot poller (useSharedSpot), the same source GEX/DEX/VEX/
// Charm/Flow read, so the whole platform makes exactly one OI-heatmap request
// for spot instead of one per mounted page — the consolidation this bar's
// original comment flagged as a later, dedicated pass.
export default function ContextBar() {
  const symbol = useMarketStore(s => s.symbol)
  const spot = useSharedSpot(symbol)
  const [ivRank, setIvRank] = useState(null)
  const [nearestExpiry, setNearestExpiry] = useState(null)

  useEffect(() => {
    let cancelled = false
    setIvRank(null)
    setNearestExpiry(null)

    const refresh = () => {
      fetchIvRank(symbol).then(d => { if (!cancelled) setIvRank(d) }).catch(() => {})
    }
    refresh()
    // IV rank is bound by the 60s VIX fetch / 180s greeks cycle — 20s
    // polling is ample headroom without 12-36x oversampling.
    const stopPolling = pollWhileVisible(refresh, 20000)

    // Expiry calendar changes at most daily — fetch once per symbol change,
    // no need for the 5s cadence the spot/IV fields use.
    fetchExpiryCalendar().then(d => {
      if (cancelled) return
      const list = d?.expiries?.[symbol]
      if (list?.length) setNearestExpiry(list[0])
    }).catch(() => {})

    return () => { cancelled = true; stopPolling() }
  }, [symbol])

  const field = (label, value, color, help) => (
    <div style={{ display: 'flex', alignItems: 'baseline', gap: '0.3rem' }}>
      <span style={{ fontSize: 'var(--type-micro)', color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.06em', display: 'inline-flex', alignItems: 'center' }}>
        {label}
        {/* CP-09: jargon gets a real, focusable definition instead of a `title=`. */}
        {help ? <MetricHelp term={label}>{help}</MetricHelp> : null}
      </span>
      <span style={{ fontFamily: 'var(--font-mono)', fontSize: 'var(--type-sm)', fontWeight: 700, color: color || 'var(--text-primary-alt)' }}>
        {value ?? '—'}
      </span>
    </div>
  )

  return (
    <div style={{
      display: 'flex', alignItems: 'center', gap: '1.1rem', flexWrap: 'wrap',
      // P4: three stacked bars were repeating the same three facts. This row no
      // longer reprints spot (the global header two rows above owns it), and the
      // padding is tighter, which buys back ~10px of viewport for the data.
      padding: '0.35rem 0.9rem', marginBottom: '0.5rem', borderRadius: '8px',
      background: 'var(--color-bg-primary)', border: '1px solid var(--color-border)',
    }}>
      {ivRank?.current_iv != null && field('ATM IV', `${ivRank.current_iv}%`, undefined, 'Implied volatility of the at-the-money strike for the nearest expiry — the market\'s priced-in expectation of movement over that period.')}
      {ivRank?.iv_percentile != null && field('IVP', Math.round(ivRank.iv_percentile), ivRank.is_high ? 'var(--signal-bearish)' : ivRank.is_low ? 'var(--signal-bullish)' : 'var(--text-primary-alt)', 'IV Percentile — where today\'s implied volatility sits within its own last-year range (0 = cheapest, 100 = most expensive). High IV favours selling premium; low IV favours buying it.')}
      {nearestExpiry && field('Expiry', `${nearestExpiry.date} (${nearestExpiry.days_to_expiry}d)`, undefined, 'The nearest option expiry used for every analytic on this page, and its days-to-expiry. Greeks and IV decay accelerate as this reaches 0.')}
    </div>
  )
}
