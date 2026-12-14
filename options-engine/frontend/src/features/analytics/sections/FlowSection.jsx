import React, { useCallback, useEffect } from 'react'
import useMarketStore from '../../../stores/marketStore'
import useAnalyticsStore from '../../../stores/analyticsStore'
import { pollWhileVisible } from '../../../utils/pollWhileVisible'
import { fetchFlow } from '../../../services/analyticsApi'
import AnalyticsMetric from '../AnalyticsMetric'
import SignalBadge from '../SignalBadge'
import ZoneRuler from '../ZoneRuler'
import InsightBanner from '../InsightBanner'
import LoadingSkeleton from '../LoadingSkeleton'
import useSharedSpot from '../useSharedSpot'
import { flowBuildupTone } from '../lexicon'
import { AsOf } from '../../../components/ui/Provenance'

const CALL_COLOR = '#4FD1C5'
const PUT_COLOR = '#DD6B20'

function fmtOi(v) {
  if (!v) return '--'
  if (v >= 1e7) return `${(v / 1e7).toFixed(2)} Cr`
  if (v >= 1e5) return `${(v / 1e5).toFixed(1)} L`
  return v.toLocaleString('en-IN')
}

function WallBar({ strike, oi, maxOi, color }) {
  const pct = maxOi > 0 ? Math.min(100, (oi / maxOi) * 100) : 0
  const barHeight = Math.max(3, (pct / 100) * 110)
  return (
    <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', flex: 1, height: '150px' }}>
      <span style={{ fontFamily: 'var(--font-mono)', fontSize: 'var(--type-micro)', color: '#94A3B8', lineHeight: 1.3, marginBottom: '0.25rem', flexShrink: 0 }}>
        {oi >= 1e7 ? `${(oi / 1e7).toFixed(1)}Cr` : oi >= 1e5 ? `${(oi / 1e5).toFixed(1)}L` : oi?.toLocaleString('en-IN')}
      </span>
      <div style={{ flex: 1, width: '100%', position: 'relative', minHeight: 0 }}>
        {/* Same low-contrast fill bug already fixed in ChainAnalyticsSection's
            OiBarCell: a flat ~12.5% fill with a border on only one edge is
            too close to the panel background to read the bar's extent at a
            glance. Same fix: a gradient fill fading toward the open end plus
            a solid full-opacity border at the exact fill boundary. */}
        <div style={{
          position: 'absolute', bottom: 0, left: '50%', transform: 'translateX(-50%)',
          width: '65%', maxWidth: '48px',
          height: `${barHeight}px`,
          background: `linear-gradient(to top, ${color}5c, ${color}24)`,
          borderTop: `2px solid ${color}`,
          borderRadius: '3px 3px 0 0',
          transition: 'height 0.3s',
        }} />
      </div>
      <span style={{ fontFamily: 'var(--font-mono)', fontSize: 'var(--type-label)', color: '#E2E8F0', fontWeight: 600, marginTop: '0.25rem', flexShrink: 0 }}>
        {strike}
      </span>
    </div>
  )
}

function buildInsight(pcr, skew, buildup, support, resistance) {
  const parts = []
  if (pcr.pcr != null) {
    const pcrRead = pcr.pcr > 1.15 ? 'put-heavy (support-leaning)' : pcr.pcr < 0.85 ? 'call-heavy (resistance-leaning)' : 'balanced'
    parts.push(`PCR ${pcr.pcr.toFixed(2)} is ${pcrRead}`)
  }
  if (skew.skew_type && skew.skew_type !== 'FLAT') {
    parts.push(`IV skew is ${skew.skew_type.toLowerCase()} (${skew.skew_pct != null ? `${skew.skew_pct}%` : ''})`)
  }
  if (resistance?.strike) parts.push(`nearest resistance at ${resistance.strike}`)
  if (support?.strike) parts.push(`nearest support at ${support.strike}`)
  if (parts.length === 0) return null
  return {
    text: parts.join(' · ') + '.',
    tone: flowBuildupTone(buildup),
  }
}

export default function FlowSection() {
  const symbol = useMarketStore(s => s.symbol)
  const flow = useAnalyticsStore(s => s.flow)
  const setFlow = useAnalyticsStore(s => s.setFlow)
  const setError = useAnalyticsStore(s => s.setError)
  const spot = useSharedSpot(symbol)

  const refresh = useCallback(async () => {
    try {
      const data = await fetchFlow(symbol)
      setFlow(data)
      setError(null)
    } catch (e) {
      setError(e.message)
    }
  }, [symbol, setFlow, setError])

  useEffect(() => {
    refresh()
    // Backend only recomputes this every ~120s (fetch_historical_all job) —
    // 20s polling gives headroom without 24x oversampling.
    const stop = pollWhileVisible(refresh, 20000)
    return stop
  }, [refresh])

  if (!flow) return <LoadingSkeleton label={`Flow / PCR / IV Skew — ${symbol}`} />

  const pcr = flow.pcr || {}
  const skew = flow.iv_skew || {}
  const walls = flow.walls || {}
  const hhi = flow.hhi || {}
  const buildupTone = flowBuildupTone(flow.buildup)

  const callWalls = walls.call_walls || []
  const putWalls = walls.put_walls || []
  const maxCallWallOi = Math.max(1, ...callWalls.map(w => w.oi || 0))
  const maxPutWallOi = Math.max(1, ...putWalls.map(w => w.oi || 0))

  const insight = buildInsight(pcr, skew, flow.buildup, walls.nearest_support, walls.nearest_resistance)
  const zones = [
    walls.nearest_resistance?.strike && { label: 'Resistance', value: walls.nearest_resistance.strike, color: CALL_COLOR, side: 'above' },
    walls.nearest_support?.strike && { label: 'Support', value: walls.nearest_support.strike, color: PUT_COLOR, side: 'below' },
  ].filter(Boolean)

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '0.6rem' }}>
      <div className="glass-panel panel panel--compact">
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.6rem' }}>
          <div style={{ fontSize: 'var(--type-micro)', color: 'var(--text-muted)', letterSpacing: '0.08em', textTransform: 'uppercase' }}>
            Flow / PCR / IV Skew {flow.live === false && <span style={{ color: 'var(--color-warning)' }}>(last snapshot)</span>}
            <AsOf provenance={flow.provenance} label="As of" style={{ marginLeft: '0.5rem', textTransform: 'none', letterSpacing: 0 }} />
          </div>
          <SignalBadge text={flow.buildup || '--'} tone={buildupTone} />
        </div>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(110px, 1fr))', gap: '0.75rem' }}>
          <AnalyticsMetric label="PCR" value={pcr.pcr != null ? pcr.pcr.toFixed(3) : '--'} hero />
          <AnalyticsMetric
            label="PCR Change"
            value={flow.pcr_change != null ? `${flow.pcr_change >= 0 ? '+' : ''}${flow.pcr_change.toFixed(3)}` : '--'}
            color={flow.pcr_change > 0 ? 'var(--signal-bullish)' : flow.pcr_change < 0 ? 'var(--signal-bearish)' : undefined}
          />
          <AnalyticsMetric label="Call OI" value={fmtOi(pcr.call_oi)} color="var(--instrument-call)" />
          <AnalyticsMetric label="Put OI" value={fmtOi(pcr.put_oi)} color="var(--instrument-put)" />
          <AnalyticsMetric label="ATM IV" value={skew.atm_iv != null ? `${skew.atm_iv}%` : '--'} />
          <AnalyticsMetric label="Skew" value={skew.skew_pct != null ? `${skew.skew_pct}%` : '--'} />
          <AnalyticsMetric label="Skew Type" value={skew.skew_type || '--'} />
          <AnalyticsMetric label="Aggression" value={flow.aggression != null ? flow.aggression.toFixed(2) : '--'} />
          <AnalyticsMetric
            label="Top-5 Concentration"
            value={hhi.top_concentration != null ? `${(hhi.top_concentration * 100).toFixed(0)}%` : '--'}
            color={hhi.top_concentration > 0.5 ? 'var(--color-warning)' : undefined}
          />
        </div>
      </div>

      {insight && <InsightBanner text={insight.text} tone={insight.tone} icon="🌊" />}

      {spot != null && zones.length > 0 && (
        <div className="glass-panel panel panel--flush">
          <div style={{ fontSize: 'var(--type-micro)', color: 'var(--text-muted)', letterSpacing: '0.08em', textTransform: 'uppercase', marginBottom: '0.2rem' }}>
            Nearest Support / Resistance
          </div>
          <ZoneRuler spot={spot} zones={zones} />
        </div>
      )}

      <div className="glass-panel panel panel--flush glass-panel--primary">
        <div style={{ fontSize: 'var(--type-micro)', color: 'var(--text-muted)', letterSpacing: '0.08em', textTransform: 'uppercase', marginBottom: '0.75rem' }}>
          OI Walls — bar length = OI weight among the top 5 per side
        </div>
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '1.5rem' }}>
          <div>
            <div style={{ fontSize: 'var(--type-label)', color: CALL_COLOR, marginBottom: '0.4rem', fontWeight: 700, textAlign: 'center' }}>CALL WALLS (RESISTANCE)</div>
            <div style={{ display: 'flex', alignItems: 'stretch', height: '150px', gap: '0.3rem' }}>
              {callWalls.map(w => (
                <WallBar key={w.strike} strike={w.strike} oi={w.oi} maxOi={maxCallWallOi} color={CALL_COLOR} />
              ))}
              {callWalls.length === 0 && <div style={{ color: 'var(--text-muted)', fontSize: 'var(--type-label)', textAlign: 'center', width: '100%' }}>--</div>}
            </div>
          </div>
          <div>
            <div style={{ fontSize: 'var(--type-label)', color: PUT_COLOR, marginBottom: '0.4rem', fontWeight: 700, textAlign: 'center' }}>PUT WALLS (SUPPORT)</div>
            <div style={{ display: 'flex', alignItems: 'stretch', height: '150px', gap: '0.3rem' }}>
              {putWalls.map(w => (
                <WallBar key={w.strike} strike={w.strike} oi={w.oi} maxOi={maxPutWallOi} color={PUT_COLOR} />
              ))}
              {putWalls.length === 0 && <div style={{ color: 'var(--text-muted)', fontSize: 'var(--type-label)', textAlign: 'center', width: '100%' }}>--</div>}
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}
