import React, { useCallback, useEffect } from 'react'
import useMarketStore from '../../../stores/marketStore'
import useAnalyticsStore from '../../../stores/analyticsStore'
import { pollWhileVisible } from '../../../utils/pollWhileVisible'
import { fetchExpectedMove } from '../../../services/analyticsApi'
import AnalyticsMetric from '../AnalyticsMetric'
import InsightBanner from '../InsightBanner'
import StrikeDataTable from '../StrikeDataTable'
import LoadingSkeleton from '../LoadingSkeleton'

// Nested horizontal range bands on a real price axis (1SD inside 2SD inside
// 3SD, spot line through all three). Replaces the earlier mirrored area
// chart, which put "-3SD..+3SD" on a categorical axis — visually cone-ish
// but not an actual price scale.
function RangeBands({ spot, bands }) {
  const lo = Math.min(...bands.map(b => b.low))
  const hi = Math.max(...bands.map(b => b.high))
  const span = hi - lo || 1
  const pct = v => ((v - lo) / span) * 100
  const rowH = 34

  return (
    <div style={{ position: 'relative', height: bands.length * rowH + 18 }}>
      {bands.map((b, i) => (
        <div key={b.label} style={{
          position: 'absolute', top: i * rowH, height: rowH - 8,
          left: `${pct(b.low)}%`, width: `${Math.max(pct(b.high) - pct(b.low), 2)}%`,
          background: `${b.color}1E`, border: `1px solid ${b.color}66`, borderRadius: '6px',
          display: 'flex', alignItems: 'center', justifyContent: 'space-between',
          padding: '0 8px', fontFamily: 'var(--font-mono)', fontSize: 'var(--type-micro)',
        }}>
          <span style={{ color: b.color, fontWeight: 700 }}>{b.low}</span>
          <span style={{ color: '#94A3B8', letterSpacing: '0.06em' }}>{b.label} · {b.prob}</span>
          <span style={{ color: b.color, fontWeight: 700 }}>{b.high}</span>
        </div>
      ))}
      <div style={{ position: 'absolute', top: 0, bottom: 14, left: `${pct(spot)}%`, width: '1px', background: '#E2E8F0' }} />
      <div style={{
        position: 'absolute', bottom: 0, left: `${pct(spot)}%`, transform: 'translateX(-50%)',
        fontFamily: 'var(--font-mono)', fontSize: 'var(--type-label)', color: '#E2E8F0', whiteSpace: 'nowrap',
      }}>
        Spot {spot}
      </div>
    </div>
  )
}

function buildInsight(move) {
  if (!move || move.spot == null || move.move_1sd == null) return null
  const pct1sd = (move.move_1sd / move.spot) * 100
  const twoSdText = move.move_2sd != null
    ? ` A move beyond ±${Math.round(move.move_2sd)} points (±${((move.move_2sd / move.spot) * 100).toFixed(1)}%, 2SD) would be a ~1-in-20 event.`
    : ''
  return {
    tone: 'neutral',
    icon: 'σ',
    text: `Market is pricing a ±${Math.round(move.move_1sd)} point (±${pct1sd.toFixed(1)}%) move by expiry at 68% confidence (1SD).${twoSdText} Treat realized moves inside the 1SD band as "calm" and moves pushing toward or past the 2SD band as "volatile" relative to what options are currently pricing.`,
  }
}

export default function ExpectedMoveSection() {
  const symbol = useMarketStore(s => s.symbol)
  const move = useAnalyticsStore(s => s.expectedMove)
  const setExpectedMove = useAnalyticsStore(s => s.setExpectedMove)
  const setError = useAnalyticsStore(s => s.setError)

  const refresh = useCallback(async () => {
    try {
      const data = await fetchExpectedMove(symbol)
      setExpectedMove(data)
      setError(null)
    } catch (e) {
      setError(e.message)
    }
  }, [symbol, setExpectedMove, setError])

  useEffect(() => {
    refresh()
    // Derived from the ATM straddle off the 180s greeks cycle — 20s polling
    // is ample headroom without 36x oversampling.
    const stop = pollWhileVisible(refresh, 20000)
    return stop
  }, [refresh])

  if (!move) return <LoadingSkeleton label={`Expected Move — ${symbol}`} />

  const bands = [
    { label: '1SD', prob: '~68%', low: move.lower_1sd, high: move.upper_1sd, color: '#4FD1C5' },
    { label: '2SD', prob: '~95%', low: move.lower_2sd, high: move.upper_2sd, color: '#D69E2E' },
    { label: '3SD', prob: '~99.7%', low: move.lower_3sd, high: move.upper_3sd, color: '#DD6B20' },
  ].filter(b => b.low != null && b.high != null)

  const insight = buildInsight(move)

  // Scenario rows derived purely from the existing payload — each SD band's
  // probability label, price range, and point/percent move relative to spot.
  // Reuses StrikeDataTable rather than a bespoke table: its `strike` sort
  // key is repurposed as the band label (a string sorts fine alphabetically
  // by the default table's comparator), and its column/fmt/color API maps
  // cleanly onto {range, points, pct, probability} without needing a new
  // one-off component.
  const scenarioRows = bands.map(b => {
    const points = move[`move_${b.label.toLowerCase()}`]
    const pct = move.spot ? (points / move.spot) * 100 : null
    return {
      strike: b.label,
      range: `${Math.round(b.low).toLocaleString('en-IN')}–${Math.round(b.high).toLocaleString('en-IN')}`,
      points: points != null ? `±${Math.round(points)}` : '--',
      pct: pct != null ? `±${pct.toFixed(1)}%` : '--',
      probability: b.prob,
      color: b.color,
    }
  })

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '0.6rem' }}>
      <div className="glass-panel panel panel--compact">
        <div style={{ fontSize: 'var(--type-micro)', color: 'var(--text-muted)', letterSpacing: '0.08em', textTransform: 'uppercase', marginBottom: '0.6rem' }}>
          Expected Move {!move.live && <span style={{ color: 'var(--color-warning)' }}>(last snapshot)</span>}
        </div>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(120px, 1fr))', gap: '0.75rem' }}>
          <AnalyticsMetric label="Spot" value={move.spot} />
          <AnalyticsMetric label="ATM Straddle" value={move.atm_straddle_price} />
          <AnalyticsMetric label="1SD Move" value={`±${move.move_1sd}`} color="var(--color-accent-blue)" hero />
          <AnalyticsMetric label="2SD Move" value={`±${move.move_2sd}`} color="var(--color-warning)" />
          <AnalyticsMetric label="3SD Move" value={`±${move.move_3sd}`} color="var(--signal-bearish)" />
          <AnalyticsMetric label="Expiry" value={move.expiry_date || '--'} />
        </div>
      </div>

      {insight && <InsightBanner text={insight.text} tone={insight.tone} icon={insight.icon} />}

      {bands.length > 0 && (
        <div className="glass-panel glass-panel--primary panel panel--compact">
          <div style={{ fontSize: 'var(--type-micro)', color: 'var(--text-muted)', letterSpacing: '0.08em', textTransform: 'uppercase', marginBottom: '0.8rem' }}>
            Probability Ranges to Expiry
          </div>
          <RangeBands spot={move.spot} bands={bands} />
        </div>
      )}

      {scenarioRows.length > 0 && (
        <div className="glass-panel panel panel--compact">
          <div style={{ fontSize: 'var(--type-micro)', color: 'var(--text-muted)', letterSpacing: '0.08em', textTransform: 'uppercase', marginBottom: '0.6rem' }}>
            Scenario Analysis — Range by Confidence Band
          </div>
          <StrikeDataTable
            defaultSortKey="strike"
            defaultSortDesc={false}
            exportName={`${symbol}_expected_move_scenarios`}
            columns={[
              { key: 'strike', label: 'Band', align: 'left', color: (v, row) => row.color },
              { key: 'range', label: 'Price Range', align: 'right', color: () => '#E2E8F0' },
              { key: 'points', label: 'Move (pts)', align: 'right', color: (v, row) => row.color },
              { key: 'pct', label: 'Move (%)', align: 'right', color: (v, row) => row.color },
              { key: 'probability', label: 'Probability', align: 'right', color: () => '#94A3B8' },
            ]}
            rows={scenarioRows}
          />
        </div>
      )}
    </div>
  )
}
