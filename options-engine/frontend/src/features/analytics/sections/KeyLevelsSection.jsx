import React, { useCallback, useEffect, useState } from 'react'
import useMarketStore from '../../../stores/marketStore'
import useAnalyticsStore from '../../../stores/analyticsStore'
import { pollWhileVisible } from '../../../utils/pollWhileVisible'
import { fetchGex, fetchFlow, fetchOiHeatmap } from '../../../services/analyticsApi'
import LoadingSkeleton from '../LoadingSkeleton'
import SignalBadge from '../SignalBadge'
import InsightBanner from '../InsightBanner'
import ZoneRuler from '../ZoneRuler'

// Aggregates support/resistance signals already computed by GEX, Flow, and
// OI Heatmap into one "at a glance" card — closes the gap-analysis doc's
// "Support & Resistance from OI" item without any new backend work, since
// every number here already exists behind an endpoint this app already
// polls elsewhere. This section just fetches the same 3 endpoints and
// synthesizes a single view.
export default function KeyLevelsSection() {
  const symbol = useMarketStore(s => s.symbol)
  const setError = useAnalyticsStore(s => s.setError)
  const [gex, setGex] = useState(null)
  const [flow, setFlow] = useState(null)
  const [oi, setOi] = useState(null)

  const refresh = useCallback(async () => {
    try {
      const [g, f, o] = await Promise.all([fetchGex(symbol), fetchFlow(symbol), fetchOiHeatmap(symbol)])
      setGex(g); setFlow(f); setOi(o)
      setError(null)
    } catch (e) {
      setError(e.message)
    }
  }, [symbol, setError])

  useEffect(() => {
    refresh()
    // Client-side synthesis of GEX+Flow+OI, all bound by the 180s
    // fetch_greeks_all/compute_eife_all cycle — 20s polling is ample headroom.
    const stop = pollWhileVisible(refresh, 20000)
    return stop
  }, [refresh])

  if (!gex || !flow || !oi) return <LoadingSkeleton label={`Key Levels — ${symbol}`} />

  const maxPain = gex.max_pain || {}
  const pin = gex.pin_strike || {}
  const flip = gex.gamma_flip || {}
  const resistance = flow.walls?.nearest_resistance
  const support = flow.walls?.nearest_support
  const callWall = (oi.strikes || []).length ? oi.strikes.reduce((a, b) => (b.call_oi > a.call_oi ? b : a)) : null
  const putWall = (oi.strikes || []).length ? oi.strikes.reduce((a, b) => (b.put_oi > a.put_oi ? b : a)) : null

  const levels = [
    resistance && { label: 'Resistance (OI Wall)', strike: resistance.strike, tone: 'bearish' },
    callWall && { label: 'Call OI Wall', strike: callWall.strike, tone: 'bearish' },
    flip.nearest_flip_above && { label: 'Gamma Flip (above)', strike: flip.nearest_flip_above, tone: 'warn' },
    maxPain.max_pain_strike && { label: 'Max Pain', strike: maxPain.max_pain_strike, tone: 'neutral' },
    pin.pin_strike && { label: 'Pin Strike', strike: pin.pin_strike, tone: 'neutral' },
    flip.nearest_flip_below && { label: 'Gamma Flip (below)', strike: flip.nearest_flip_below, tone: 'warn' },
    putWall && { label: 'Put OI Wall', strike: putWall.strike, tone: 'bullish' },
    support && { label: 'Support (OI Wall)', strike: support.strike, tone: 'bullish' },
  ].filter(Boolean).sort((a, b) => b.strike - a.strike)

  const nearestLevel = oi.spot
    ? levels.reduce((best, l) => (best == null || Math.abs(l.strike - oi.spot) < Math.abs(best.strike - oi.spot) ? l : best), null)
    : null
  const keyLevelsInsight = nearestLevel
    ? { text: `Spot (${oi.spot}) is closest to ${nearestLevel.label} at ${nearestLevel.strike} — ${Math.abs(nearestLevel.strike - oi.spot).toFixed(0)} pts away — the nearest level likely to matter first if price moves.`, tone: nearestLevel.tone }
    : null

  return (
    <div className="glass-panel glass-panel--primary panel panel--compact">
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.8rem' }}>
        <div style={{ fontSize: 'var(--type-micro)', color: 'var(--text-muted)', letterSpacing: '0.08em', textTransform: 'uppercase' }}>
          Key Levels{gex.live === false ? ' (last snapshot)' : ''}
        </div>
        <SignalBadge text={gex.gamma_regime} tone={gex.gamma_regime === 'LONG_GAMMA' ? 'bullish' : gex.gamma_regime === 'SHORT_GAMMA' ? 'bearish' : 'neutral'} />
      </div>

      {keyLevelsInsight && (
        <div style={{ marginBottom: '0.8rem' }}>
          <InsightBanner text={keyLevelsInsight.text} tone={keyLevelsInsight.tone} icon="🎯" />
        </div>
      )}

      {oi.spot > 0 && levels.length > 0 && (
        <ZoneRuler
          spot={oi.spot}
          zones={levels.map(l => ({
            label: l.label, value: l.strike,
            color: l.tone === 'bullish' ? 'var(--signal-bullish)' : l.tone === 'bearish' ? 'var(--signal-bearish)' : l.tone === 'warn' ? 'var(--signal-warn)' : 'var(--signal-neutral)',
            side: l.strike >= oi.spot ? 'above' : 'below',
          }))}
        />
      )}

      <div style={{ display: 'flex', flexDirection: 'column', gap: '0.3rem' }}>
        {levels.map((l, i) => {
          const isSpotRow = oi.spot && Math.abs(l.strike - oi.spot) < 30
          return (
            <div key={`${l.label}-${l.strike}`} style={{
              display: 'grid', gridTemplateColumns: '1fr 90px', alignItems: 'center',
              padding: '0.35rem 0.6rem', borderRadius: '6px',
              background: isSpotRow ? 'rgba(214,158,46,0.08)' : 'rgba(255,255,255,0.02)',
            }}>
              <span style={{ fontSize: 'var(--type-label)', color: l.tone === 'bullish' ? 'var(--signal-bullish)' : l.tone === 'bearish' ? 'var(--signal-bearish)' : l.tone === 'warn' ? 'var(--signal-warn)' : 'var(--signal-neutral)' }}>
                {l.label}
              </span>
              <span style={{ fontFamily: 'var(--font-mono)', fontSize: 'var(--type-sm)', fontWeight: 700, textAlign: 'right', color: '#E2E8F0' }}>
                {l.strike}
              </span>
            </div>
          )
        })}
        {oi.spot > 0 && (
          <div style={{
            display: 'grid', gridTemplateColumns: '1fr 90px', alignItems: 'center',
            padding: '0.35rem 0.6rem', marginTop: '0.2rem', borderTop: '1px solid rgba(255,255,255,0.08)', paddingTop: '0.5rem',
          }}>
            <span style={{ fontSize: 'var(--type-label)', color: '#E2E8F0', fontWeight: 700 }}>Live Spot</span>
            <span style={{ fontFamily: 'var(--font-mono)', fontSize: 'var(--type-body)', fontWeight: 700, textAlign: 'right', color: '#D69E2E', lineHeight: 1 }}>
              {oi.spot}
            </span>
          </div>
        )}
      </div>
    </div>
  )
}
