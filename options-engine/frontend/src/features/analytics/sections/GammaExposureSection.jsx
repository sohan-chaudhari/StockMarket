import React, { useCallback, useEffect } from 'react'
import useMarketStore from '../../../stores/marketStore'
import useAnalyticsStore from '../../../stores/analyticsStore'
import { pollWhileVisible } from '../../../utils/pollWhileVisible'
import { fetchGex } from '../../../services/analyticsApi'
import AnalyticsMetric from '../AnalyticsMetric'
import SignalBadge from '../SignalBadge'
import StrikeProfileChart from '../StrikeProfileChart'
import ZoneRuler from '../ZoneRuler'
import InsightBanner from '../InsightBanner'
import StrikeDataTable from '../StrikeDataTable'
import LoadingSkeleton from '../LoadingSkeleton'
import PanelHeader from '../PanelHeader'
import { fmtCr, computeWalls, greekTableColumns } from '../greekUtils'
import useSharedSpot from '../useSharedSpot'
import { AsOf } from '../../../components/ui/Provenance'

function buildInsight(agg, regime, callWall, putWall, spot, flip) {
  if (!regime) return null
  const netGexCr = ((agg.net_gex || 0) / 10000000).toFixed(1)
  if (regime === 'SHORT_GAMMA') {
    return {
      tone: 'bearish', icon: '⚠',
      text: `Dealers are net SHORT gamma (${netGexCr} Cr) — they must sell into declines and buy into rallies, which AMPLIFIES moves in both directions. Call wall ${callWall ?? '--'} and put wall ${putWall ?? '--'} are the strikes most likely to see sharp reactions.`,
    }
  }
  if (regime === 'LONG_GAMMA') {
    return {
      tone: 'bullish', icon: '🛡',
      text: `Dealers are net LONG gamma (+${netGexCr} Cr) — they sell into rallies and buy into declines, which DAMPENS volatility and tends to pin price between the call wall ${callWall ?? '--'} and put wall ${putWall ?? '--'}.`,
    }
  }
  return {
    tone: 'neutral', icon: 'ℹ',
    text: `Gamma exposure is balanced (${netGexCr} Cr net) — no strong dealer-hedging bias currently. Watch the flip level${flip?.current_zone ? ` (${flip.current_zone} zone)` : ''} for a regime change.`,
  }
}

export default function GammaExposureSection() {
  const symbol = useMarketStore(s => s.symbol)
  const gex = useAnalyticsStore(s => s.gex)
  const setGex = useAnalyticsStore(s => s.setGex)
  const setError = useAnalyticsStore(s => s.setError)
  // GEX itself doesn't carry a spot field — read it from the shared spot
  // poller (one OI-heatmap request across all pages) rather than fetching
  // OI heatmap here just for the number.
  const spot = useSharedSpot(symbol)

  const refresh = useCallback(async () => {
    try {
      const data = await fetchGex(symbol)
      setGex(data)
      setError(null)
    } catch (e) {
      setError(e.message)
    }
  }, [symbol, setGex, setError])

  useEffect(() => {
    refresh()
    // Backend only recomputes GEX every 180s (fetch_greeks_all job) — 20s
    // polling gives ~9x headroom for responsiveness without 36x oversampling.
    const stop = pollWhileVisible(refresh, 20000)
    return stop
  }, [refresh])

  if (!gex) return <LoadingSkeleton label={`Gamma Exposure — ${symbol}`} />

  const agg = gex.aggregate || {}
  const maxPain = gex.max_pain || {}
  const pin = gex.pin_strike || {}
  const flip = gex.gamma_flip || {}

  // Backend gex_profile rows are pre-grouped: {strike, call_gex, put_gex}
  const rows = (gex.gex_profile || []).map(p => ({ strike: p.strike, call: p.call_gex || 0, put: p.put_gex || 0 }))
  // 2026-11-02: prefer the backend's full-chain walls; the local fallback only
  // matters for an older/cached payload. Previously both were computed from a
  // profile truncated to the 15 strikes nearest spot, so a real wall further
  // away could never be reported.
  const _localWalls = computeWalls(rows)
  const callWall = gex.call_wall ?? _localWalls.callWall
  const putWall = gex.put_wall ?? _localWalls.putWall
  const band = gex.band || null

  const flipLines = [
    flip.nearest_flip_above && { x: flip.nearest_flip_above, label: 'Flip ↑', color: '#C9B473' },
    flip.nearest_flip_below && { x: flip.nearest_flip_below, label: 'Flip ↓', color: '#C9B473' },
  ].filter(Boolean)

  // Walls are drawn on the chart as well as in the zone ruler. Use the -text
  // variants: the base instrument colours (#4FD1C5 / #DD6B20) are too dark to
  // read as thin lines/labels on the dark panel, which is why the PW label was
  // effectively invisible.
  const wallLines = [
    callWall && { x: callWall, label: `CW ${callWall}`, color: 'var(--instrument-call-text)' },
    putWall && { x: putWall, label: `PW ${putWall}`, color: 'var(--instrument-put-text)' },
  ].filter(Boolean)

  const insight = buildInsight(agg, gex.gamma_regime, callWall, putWall, spot, flip)

  const zones = [
    callWall && { label: 'Call Wall', value: callWall, color: 'var(--instrument-call-text)', side: 'above' },
    putWall && { label: 'Put Wall', value: putWall, color: 'var(--instrument-put-text)', side: 'below' },
    maxPain.max_pain_strike && { label: 'Max Pain', value: maxPain.max_pain_strike, color: '#94A3B8', side: 'above' },
    pin.pin_strike && { label: 'Pin', value: pin.pin_strike, color: 'var(--color-warning)', side: 'below' },
  ].filter(Boolean)

  const tableRows = rows.map(r => ({ ...r, net: (r.call || 0) - (r.put || 0) }))

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '0.6rem' }}>
      <div className="glass-panel panel panel--compact">
        <PanelHeader
          title={<>Gamma Exposure {!gex.live && <span style={{ color: 'var(--color-warning)' }}>(last snapshot)</span>}</>}
          right={(
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: '0.5rem' }}>
              <AsOf provenance={gex.provenance} label="As of" />
              <SignalBadge text={gex.gamma_regime} tone={gex.gamma_regime === 'LONG_GAMMA' ? 'bullish' : gex.gamma_regime === 'SHORT_GAMMA' ? 'bearish' : 'neutral'} />
            </span>
          )}
        />
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(110px, 1fr))', gap: '0.75rem' }}>
          <AnalyticsMetric label="Net GEX" value={fmtCr(agg.net_gex)} color={agg.net_gex >= 0 ? 'var(--signal-bullish)' : 'var(--signal-bearish)'} hero />
          <AnalyticsMetric label="Call GEX" value={fmtCr(agg.call_gex)} color="var(--instrument-call)" />
          <AnalyticsMetric label="Put GEX" value={fmtCr(agg.put_gex)} color="var(--instrument-put)" />
          <AnalyticsMetric label="Call Wall" value={callWall ?? '--'} color="var(--instrument-call)" />
          <AnalyticsMetric label="Put Wall" value={putWall ?? '--'} color="var(--instrument-put)" />
          <AnalyticsMetric label="Max Pain" value={maxPain.max_pain_strike ?? '--'} />
          <AnalyticsMetric label="Pin Strike" value={pin.pin_strike ?? '--'} />
          <AnalyticsMetric label="Gamma Zone" value={flip.current_zone || '--'} />
          <AnalyticsMetric label="GEX Ratio" value={agg.gex_ratio != null ? agg.gex_ratio.toFixed(2) : '--'} />
          <AnalyticsMetric label="Days to Expiry" value={gex.days_to_expiry ?? '--'} />
        </div>
      </div>

      {rows.length > 0 && (
        <div className="glass-panel glass-panel--primary panel panel--compact">
          <PanelHeader title="Gamma Profile — Call vs Put GEX by Strike" />
          <StrikeProfileChart
            rows={rows}
            referenceX={maxPain.max_pain_strike}
            referenceLabel="Max Pain"
            referenceLines={[...wallLines, ...flipLines]}
            spotX={spot ?? band?.spot ?? null}
            band={band}
            height={260}
          />
        </div>
      )}

      {spot != null && zones.length > 0 && (
        <div className="glass-panel panel panel--flush">
          <PanelHeader title="Dealer Support / Resistance Map" style={{ marginBottom: '0.2rem' }} />
          <ZoneRuler spot={spot} zones={zones} />
        </div>
      )}

      {insight && <InsightBanner text={insight.text} tone={insight.tone} icon={insight.icon} />}

      {tableRows.length > 0 && (
        <div className="glass-panel panel panel--compact">
          <PanelHeader title="Strike-Level GEX" />
          <StrikeDataTable
            defaultSortKey="net"
            exportName={`${symbol}_gamma_exposure`}
            columns={greekTableColumns('GEX')}
            rows={tableRows}
          />
        </div>
      )}
    </div>
  )
}
