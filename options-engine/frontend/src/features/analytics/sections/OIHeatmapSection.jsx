import React, { useCallback, useEffect } from 'react'
import { ResponsiveContainer, BarChart, CartesianGrid, XAxis, YAxis, Tooltip, Legend, Bar, ReferenceLine } from 'recharts'
import useMarketStore from '../../../stores/marketStore'
import useAnalyticsStore from '../../../stores/analyticsStore'
import { pollWhileVisible } from '../../../utils/pollWhileVisible'
import { fetchOiHeatmap } from '../../../services/analyticsApi'
import AnalyticsMetric from '../AnalyticsMetric'
import LoadingSkeleton from '../LoadingSkeleton'
import SignalBadge from '../SignalBadge'
import ZoneRuler from '../ZoneRuler'
import InsightBanner from '../InsightBanner'
import PanelHeader from '../PanelHeader'
import { buildupLabel } from '../lexicon'
import { AsOf } from '../../../components/ui/Provenance'

function fmtOi(v) {
  if (!v) return '--'
  if (v >= 1e7) return `${(v / 1e7).toFixed(2)} Cr`
  if (v >= 1e5) return `${(v / 1e5).toFixed(1)} L`
  return v.toLocaleString('en-IN')
}

function buildInsight(pcr, callWall, putWall, bullishSides, bearishSides) {
  if (pcr == null) return null

  let tone = 'neutral'
  let pcrText
  if (pcr > 1.15) {
    tone = 'bullish'
    pcrText = `PCR is elevated at ${pcr.toFixed(2)} — put OI outweighs call OI, which is typically read as support-heavy / bearish-hedge-heavy positioning`
  } else if (pcr < 0.85) {
    tone = 'bearish'
    pcrText = `PCR is low at ${pcr.toFixed(2)} — call OI outweighs put OI, which is typically read as resistance-heavy / call-writer-heavy positioning`
  } else {
    tone = 'neutral'
    pcrText = `PCR is balanced at ${pcr.toFixed(2)} — no strong put/call OI skew right now`
  }

  const wallText = callWall != null && putWall != null
    ? ` Watch the call wall ${callWall} (resistance) and put wall ${putWall} (support) as the key OI levels.`
    : ''

  let scanText = ''
  if (bullishSides > 0 || bearishSides > 0) {
    if (bullishSides > bearishSides) {
      scanText = ` The buildup scan also leans bullish (${bullishSides}↑ / ${bearishSides}↓ strikes), reinforcing the case for upside.`
      if (tone === 'neutral') tone = 'bullish'
    } else if (bearishSides > bullishSides) {
      scanText = ` The buildup scan also leans bearish (${bullishSides}↑ / ${bearishSides}↓ strikes), reinforcing the case for downside.`
      if (tone === 'neutral') tone = 'bearish'
    } else {
      scanText = ` The buildup scan is split evenly (${bullishSides}↑ / ${bearishSides}↓ strikes), so OI positioning alone isn't conclusive.`
    }
  }

  return { tone, text: `${pcrText}.${wallText}${scanText}` }
}

export default function OIHeatmapSection() {
  const symbol = useMarketStore(s => s.symbol)
  const heatmap = useAnalyticsStore(s => s.oiHeatmap)
  const setOiHeatmap = useAnalyticsStore(s => s.setOiHeatmap)
  const setError = useAnalyticsStore(s => s.setError)

  const refresh = useCallback(async () => {
    try {
      const data = await fetchOiHeatmap(symbol)
      setOiHeatmap(data)
      setError(null)
    } catch (e) {
      setError(e.message)
    }
  }, [symbol, setOiHeatmap, setError])

  useEffect(() => {
    refresh()
    // Backend only recomputes this every ~120s (fetch_historical_all job) —
    // 20s polling gives headroom without 24x oversampling.
    const stop = pollWhileVisible(refresh, 20000)
    return stop
  }, [refresh])

  if (!heatmap) return <LoadingSkeleton label={`OI Heatmap — ${symbol}`} />

  const all = heatmap.strikes || []
  // 2026-11-03: show exactly the backend's ATM ±7 window (re-anchored to spot
  // every cycle) instead of an arbitrary 5% band, so the page is the same 15
  // strikes as GEX and follows NIFTY as it moves.
  const strikes = (heatmap.band?.strikes?.length)
    ? all.filter(s => heatmap.band.strikes.includes(s.strike))
    : all.filter(s => Math.abs(s.strike - heatmap.spot) / heatmap.spot <= 0.05)

  // Full-chain summary — walls, PCR, and buildup scan use the whole chain,
  // not just the 5% window shown in the chart below.
  const totCall = all.reduce((a, s) => a + s.call_oi, 0)
  const totPut = all.reduce((a, s) => a + s.put_oi, 0)
  // OI-momentum (backend already computes call_oi_change/put_oi_change per
  // strike) -- previously computed and returned but never surfaced anywhere
  // on this page, which otherwise only shows static totals.
  const totCallChange = all.reduce((a, s) => a + (s.call_oi_change || 0), 0)
  const totPutChange = all.reduce((a, s) => a + (s.put_oi_change || 0), 0)
  const pcr = totCall > 0 ? (totPut / totCall) : null
  const callWall = all.length ? all.reduce((a, b) => (b.call_oi > a.call_oi ? b : a)).strike : null
  const putWall = all.length ? all.reduce((a, b) => (b.put_oi > a.put_oi ? b : a)).strike : null

  const bullishSides = all.filter(s => s.call_buildup === 'SHORT_COVERING' || s.put_buildup === 'LONG_BUILDUP').length
  const bearishSides = all.filter(s => s.call_buildup === 'LONG_BUILDUP' || s.put_buildup === 'SHORT_COVERING').length
  const scanTone = bullishSides > bearishSides ? 'bullish' : bearishSides > bullishSides ? 'bearish' : 'neutral'

  const insight = buildInsight(pcr, callWall, putWall, bullishSides, bearishSides)

  const zones = [
    callWall != null && { label: 'Call Wall', value: callWall, color: 'var(--instrument-call-text)', side: 'above' },
    putWall != null && { label: 'Put Wall', value: putWall, color: 'var(--instrument-put-text)', side: 'below' },
  ].filter(Boolean)

  // Vertical bar chart (strike on x-axis, OI as bar height) replacing the
  // old horizontal per-row bar list — matches Sensibull's own OI Change
  // chart orientation. Colors keep this platform's teal(call)/orange(put)
  // instrument convention rather than Sensibull's literal red/green, the
  // same precedent ChainAnalyticsSection's OiBarCell already set. Buildup
  // labels (Long Buildup / Short Covering / etc.) move into the tooltip
  // instead of always-visible inline text — the row list's text density
  // was the "not looking great" clutter; hovering a bar still surfaces it.
  const chartData = strikes.map(s => ({
    strike: s.strike, call_oi: s.call_oi, put_oi: s.put_oi,
    call_buildup: s.call_buildup, put_buildup: s.put_buildup,
    call_oi_change: s.call_oi_change, put_oi_change: s.put_oi_change,
  }))
  // ReferenceLine on a categorical axis needs an exact category match, so
  // snap the spot marker to the nearest strike actually in the chart rather
  // than the raw (non-integer) spot price.
  const nearestStrike = chartData.length
    ? chartData.reduce((best, s) => Math.abs(s.strike - heatmap.spot) < Math.abs(best.strike - heatmap.spot) ? s : best).strike
    : null

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '0.6rem' }}>
      <div className="glass-panel panel panel--compact">
        <PanelHeader
          title="Open Interest Summary"
          right={(
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: '0.5rem' }}>
              <AsOf provenance={heatmap.provenance} label="As of" />
              {(bullishSides > 0 || bearishSides > 0) && (
                <SignalBadge text={`OI Scan: ${bullishSides}↑ / ${bearishSides}↓`} tone={scanTone} />
              )}
            </span>
          )}
        />
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(110px, 1fr))', gap: '0.75rem' }}>
          <AnalyticsMetric label="Total Call OI" value={fmtOi(totCall)} color="var(--instrument-call)" />
          <AnalyticsMetric label="Total Put OI" value={fmtOi(totPut)} color="var(--instrument-put)" />
          {/* CP-04: PCR was coloured with the CE teal / PE orange pair, which made
              a ratio look like an option side (the F-01 ambiguity). It now uses
              the signal vocabulary with the same thresholds FlowSection's own
              narrative uses: >1.15 put-heavy (support-leaning), <0.85 call-heavy
              (resistance-leaning), otherwise neutral. */}
          <AnalyticsMetric
            label="PCR"
            value={pcr != null ? pcr.toFixed(3) : '--'}
            color={pcr == null ? 'var(--text-primary-alt)' : pcr > 1.15 ? 'var(--signal-bullish)' : pcr < 0.85 ? 'var(--signal-bearish)' : 'var(--text-primary-alt)'}
            hero
          />
          <AnalyticsMetric label="Call Wall" value={callWall ?? '--'} color="var(--instrument-call)" />
          <AnalyticsMetric label="Put Wall" value={putWall ?? '--'} color="var(--instrument-put)" />
          <AnalyticsMetric label="Call OI Δ" value={`${totCallChange >= 0 ? '+' : ''}${fmtOi(totCallChange)}`} color="var(--instrument-call)" />
          <AnalyticsMetric label="Put OI Δ" value={`${totPutChange >= 0 ? '+' : ''}${fmtOi(totPutChange)}`} color="var(--instrument-put)" />
        </div>
      </div>

      {heatmap.spot != null && zones.length > 0 && (
        <div className="glass-panel panel panel--flush">
          <PanelHeader title="OI Wall Map" style={{ marginBottom: '0.2rem' }} />
          <ZoneRuler spot={heatmap.spot} zones={zones} />
        </div>
      )}

      {insight && <InsightBanner text={insight.text} tone={insight.tone} />}

      <div className="glass-panel glass-panel--primary panel panel--compact">
        <PanelHeader title={`OI Heatmap (ATM ±7 strikes, spot ${heatmap.spot})`} />
        {chartData.length > 0 ? (
          <ResponsiveContainer width="100%" height={320}>
            <BarChart data={chartData} margin={{ top: 4, right: 8, left: 0, bottom: 4 }}>
              <CartesianGrid strokeDasharray="3 3" stroke="rgba(255,255,255,0.05)" />
              <XAxis dataKey="strike" tick={{ fontSize: 11, fill: '#8A9CB5' }} />
              <YAxis tick={{ fontSize: 11, fill: '#8A9CB5' }} tickFormatter={fmtOi} width={48} />
              <Tooltip
                contentStyle={{ background: 'var(--color-bg-primary)', border: '1px solid rgba(255,255,255,0.08)', fontSize: 'var(--type-label)' }}
                labelFormatter={v => `Strike ${v}`}
                formatter={(value, name, props) => {
                  if (name === 'call_oi') {
                    const b = props.payload.call_buildup
                    const chg = props.payload.call_oi_change
                    const chgText = chg != null ? ` (${chg >= 0 ? '+' : ''}${fmtOi(chg)})` : ''
                    return [`${fmtOi(value)}${chgText}${b && b !== 'NEUTRAL' ? ` — ${buildupLabel(b)}` : ''}`, 'Call OI']
                  }
                  if (name === 'put_oi') {
                    const b = props.payload.put_buildup
                    const chg = props.payload.put_oi_change
                    const chgText = chg != null ? ` (${chg >= 0 ? '+' : ''}${fmtOi(chg)})` : ''
                    return [`${fmtOi(value)}${chgText}${b && b !== 'NEUTRAL' ? ` — ${buildupLabel(b)}` : ''}`, 'Put OI']
                  }
                  return [value, name]
                }}
              />
              <Legend wrapperStyle={{ fontSize: 'var(--type-micro)' }} formatter={name => name === 'call_oi' ? 'Call OI' : 'Put OI'} />
              {nearestStrike != null && (
                <ReferenceLine x={nearestStrike} stroke="#E2E8F0" strokeDasharray="3 3" label={{ value: 'Spot', fontSize: 'var(--type-micro)', fill: '#E2E8F0', position: 'top' }} />
              )}
              <Bar dataKey="call_oi" name="call_oi" fill="#4FD1C5" radius={[2, 2, 0, 0]} />
              <Bar dataKey="put_oi" name="put_oi" fill="#DD6B20" radius={[2, 2, 0, 0]} />
            </BarChart>
          </ResponsiveContainer>
        ) : (
          <div style={{ color: 'var(--text-muted)', fontSize: 'var(--type-label)', textAlign: 'center', padding: '1.5rem' }}>No strikes within range.</div>
        )}
      </div>
    </div>
  )
}
