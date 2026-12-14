import React, { useCallback, useEffect } from 'react'
import useMarketStore from '../../../stores/marketStore'
import useAnalyticsStore from '../../../stores/analyticsStore'
import { pollWhileVisible } from '../../../utils/pollWhileVisible'
import { fetchDex } from '../../../services/analyticsApi'
import AnalyticsMetric from '../AnalyticsMetric'
import StrikeProfileChart from '../StrikeProfileChart'
import ZoneRuler from '../ZoneRuler'
import InsightBanner from '../InsightBanner'
import StrikeDataTable from '../StrikeDataTable'
import LoadingSkeleton from '../LoadingSkeleton'
import PanelHeader from '../PanelHeader'
import SignalBadge from '../SignalBadge'
import { fmtCr, groupByStrike, computeWalls, greekTableColumns } from '../greekUtils'
import useSharedSpot from '../useSharedSpot'

function buildInsight(dex, callWall, putWall) {
  const netDex = dex.net_dex || 0
  const callAbs = Math.abs(dex.call_dex || 0)
  const putAbs = Math.abs(dex.put_dex || 0)
  const totalAbs = callAbs + putAbs
  const netDexCr = (netDex / 10000000).toFixed(1)
  const skewPct = totalAbs > 0 ? Math.abs(netDex) / totalAbs * 100 : 0
  const lopsided = skewPct >= 30

  if (netDex > 0) {
    return {
      tone: 'bullish', icon: lopsided ? '⚠' : 'ℹ',
      text: `Net DEX is positive (${netDexCr} Cr) — dealers hold net positive delta, so their hedging flow is a rally-dampener: as price rises they sell the underlying to stay hedged.${lopsided ? ` Positioning is skewed (${skewPct.toFixed(0)}% one-sided) toward the ${callWall ?? '--'} strike, the peak call-delta concentration.` : ` Peak call-delta strike is ${callWall ?? '--'} and peak put-delta strike is ${putWall ?? '--'}.`}`,
    }
  }
  if (netDex < 0) {
    return {
      tone: 'bearish', icon: lopsided ? '⚠' : 'ℹ',
      text: `Net DEX is negative (${netDexCr} Cr) — dealers hold net negative delta, so their hedging flow amplifies moves: as price falls they sell more to stay hedged.${lopsided ? ` Positioning is skewed (${skewPct.toFixed(0)}% one-sided) toward the ${putWall ?? '--'} strike, the peak put-delta concentration.` : ` Peak call-delta strike is ${callWall ?? '--'} and peak put-delta strike is ${putWall ?? '--'}.`}`,
    }
  }
  return {
    tone: 'neutral', icon: 'ℹ',
    text: `Net DEX is roughly flat (${netDexCr} Cr) — no strong directional delta-hedging bias currently. Peak call-delta strike is ${callWall ?? '--'} and peak put-delta strike is ${putWall ?? '--'}.`,
  }
}

export default function DeltaExposureSection() {
  const symbol = useMarketStore(s => s.symbol)
  const dex = useAnalyticsStore(s => s.dex)
  const setDex = useAnalyticsStore(s => s.setDex)
  const setError = useAnalyticsStore(s => s.setError)
  // DEX doesn't carry a spot field — read it from the shared spot poller,
  // same as the other Greek pages, instead of fetching OI heatmap here.
  const spot = useSharedSpot(symbol)

  const refresh = useCallback(async () => {
    try {
      const data = await fetchDex(symbol)
      setDex(data)
      setError(null)
    } catch (e) {
      setError(e.message)
    }
  }, [symbol, setDex, setError])

  useEffect(() => {
    refresh()
    // Backend only recomputes DEX every 180s (fetch_greeks_all job) — 20s
    // polling gives ~9x headroom for responsiveness without 36x oversampling.
    const stop = pollWhileVisible(refresh, 20000)
    return stop
  }, [refresh])

  if (!dex) return <LoadingSkeleton label={`Delta Exposure — ${symbol}`} />

  const rows = groupByStrike(dex.profile, 'dex')
  const { callWall, putWall } = computeWalls(rows)
  const band = dex.band || null
  const chartSpot = dex.spot ?? spot ?? band?.spot ?? null

  const insight = buildInsight(dex, callWall, putWall)

  const zones = [
    callWall && { label: 'Peak Call Δ', value: callWall, color: 'var(--instrument-call-text)', side: 'above' },
    putWall && { label: 'Peak Put Δ', value: putWall, color: 'var(--instrument-put-text)', side: 'below' },
  ].filter(Boolean)

  const tableRows = rows.map(r => ({ ...r, net: (r.call || 0) - (r.put || 0) }))

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '0.6rem' }}>
      <div className="glass-panel panel panel--compact">
        <PanelHeader
          title={<>Delta Exposure {dex.live === false && <span style={{ color: 'var(--color-warning)' }}>(last snapshot)</span>}</>}
          right={<SignalBadge text={dex.net_dex > 0 ? 'NET POSITIVE' : dex.net_dex < 0 ? 'NET NEGATIVE' : 'FLAT'} tone={insight?.tone || 'neutral'} />}
        />
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(110px, 1fr))', gap: '0.75rem' }}>
          <AnalyticsMetric label="Net DEX" value={fmtCr(dex.net_dex)} color={dex.net_dex >= 0 ? 'var(--signal-bullish)' : 'var(--signal-bearish)'} hero />
          <AnalyticsMetric label="Call DEX" value={fmtCr(dex.call_dex)} color="var(--instrument-call)" />
          <AnalyticsMetric label="Put DEX" value={fmtCr(dex.put_dex)} color="var(--instrument-put)" />
          <AnalyticsMetric label="Peak Call Δ" value={callWall ?? '--'} color="var(--instrument-call)" />
          <AnalyticsMetric label="Peak Put Δ" value={putWall ?? '--'} color="var(--instrument-put)" />
          <AnalyticsMetric label="Days to Expiry" value={dex.days_to_expiry ?? '--'} />
        </div>
      </div>

      {dex.profile?.length > 0 && (
        <div className="glass-panel glass-panel--primary panel panel--compact">
          <PanelHeader title="Delta Ladder — Call vs Put with Cumulative Net Profile" />
          <StrikeProfileChart
            profile={dex.profile}
            valueKey="dex"
            showCumulative
            height={260}
            spotX={chartSpot}
            band={band}
            referenceLines={[
              callWall && { x: callWall, label: `CW ${callWall}`, color: 'var(--instrument-call-text)' },
              putWall && { x: putWall, label: `PW ${putWall}`, color: 'var(--instrument-put-text)' },
            ].filter(Boolean)}
          />
        </div>
      )}

      {spot != null && zones.length > 0 && (
        <div className="glass-panel panel panel--flush">
          <PanelHeader title="Delta Concentration Map" style={{ marginBottom: '0.2rem' }} />
          <ZoneRuler spot={spot} zones={zones} />
        </div>
      )}

      {insight && <InsightBanner text={insight.text} tone={insight.tone} icon={insight.icon} />}

      {tableRows.length > 0 && (
        <div className="glass-panel panel panel--compact">
          <PanelHeader title="Strike-Level DEX" />
          <StrikeDataTable
            defaultSortKey="net"
            exportName={`${symbol}_delta_exposure`}
            columns={greekTableColumns('DEX')}
            rows={tableRows}
          />
        </div>
      )}
    </div>
  )
}
