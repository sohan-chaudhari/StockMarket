import React from 'react'
import useMarketStore from '../../stores/marketStore'

/**
 * Pre-market / closed-market state for the live dashboard (S6).
 *
 * The live audit captured the dashboard at 07:28 IST — before the 09:15 open —
 * and it rendered 39 em-dashes with no explanation: SWING HIGH --, OI SUPPORT --,
 * CALL WALL --, "-- / 100 COHERENCE", every convexity zone "--", and inside that
 * the one honest line "No entry zones computed yet — waiting for a live signal
 * cycle". A first-time user sees a broken product rather than a closed market.
 *
 * This states the situation once, above the panels, and then leaves the panels
 * to be empty — which is the truth, and is fine once it has been explained.
 * Renders nothing at all while the market is open, so a trading day looks
 * exactly as it did before.
 */
export default function MarketStatusNotice() {
  const marketStatus = useMarketStore((s) => s.market_status)
  if (!marketStatus || marketStatus !== 'CLOSED') return null

  const istTime = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit', hour12: false,
  }).format(new Date())

  return (
    <div
      role="status"
      className="glass-panel panel panel--compact"
      style={{
        display: 'flex', alignItems: 'center', gap: '0.6rem', flexWrap: 'wrap',
        marginBottom: '0.6rem',
        borderLeft: '2px solid var(--color-warning)',
      }}
    >
      <span style={{
        fontFamily: 'var(--font-mono)', fontSize: 'var(--type-micro)', fontWeight: 700,
        letterSpacing: '0.1em', textTransform: 'uppercase', color: 'var(--color-warning)',
      }}>
        Market closed
      </span>
      <span style={{ fontSize: 'var(--type-label)', color: 'var(--color-text-secondary)' }}>
        {istTime} IST — panels below show the last completed data cycle. Live Greeks,
        OI walls and flow resume when NSE opens at 09:15 IST.
      </span>
    </div>
  )
}
