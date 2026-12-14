import React, { useCallback, useEffect, useState } from 'react'
import useMarketStore from '../../../stores/marketStore'
import useAnalyticsStore from '../../../stores/analyticsStore'
import { pollWhileVisible } from '../../../utils/pollWhileVisible'
import { fetchVex } from '../../../services/analyticsApi'
import AnalyticsMetric from '../AnalyticsMetric'
import StrikeProfileChart from '../StrikeProfileChart'
import StrikeHeatmap from '../StrikeHeatmap'
import ZoneRuler from '../ZoneRuler'
import InsightBanner from '../InsightBanner'
import StrikeDataTable from '../StrikeDataTable'
import LoadingSkeleton from '../LoadingSkeleton'
import PanelHeader from '../PanelHeader'
import SignalBadge from '../SignalBadge'
import { fmtCr, netByStrike, groupByStrike, computeWalls, greekTableColumns } from '../greekUtils'
import useSharedSpot from '../useSharedSpot'

function buildInsight(vex, callWall, putWall) {
  const netVex = vex.net_vex || 0
  const callAbs = Math.abs(vex.call_vex || 0)
  const putAbs = Math.abs(vex.put_vex || 0)
  const totalAbs = callAbs + putAbs
  const netVexCr = (netVex / 10000000).toFixed(1)
  const skewPct = totalAbs > 0 ? Math.abs(netVex) / totalAbs * 100 : 0
  const lopsided = skewPct >= 30

  if (netVex > 0) {
    return {
      tone: 'bullish', icon: lopsided ? '⚠' : 'ℹ',
      text: `Net VEX is positive (${netVexCr} Cr) — a rise in IV would push dealer delta higher, so dealers would need to BUY the underlying to stay hedged as vol expands.${lopsided ? ` Exposure is concentrated (${skewPct.toFixed(0)}% one-sided) near ${callWall ?? '--'}, the peak call-vanna strike — that's where a vol spike would have the largest hedging impact.` : ` Peak call-vanna strike is ${callWall ?? '--'} and peak put-vanna strike is ${putWall ?? '--'}.`}`,
    }
  }
  if (netVex < 0) {
    return {
      tone: 'bearish', icon: lopsided ? '⚠' : 'ℹ',
      text: `Net VEX is negative (${netVexCr} Cr) — a rise in IV would push dealer delta lower, so dealers would need to SELL the underlying to stay hedged as vol expands.${lopsided ? ` Exposure is concentrated (${skewPct.toFixed(0)}% one-sided) near ${putWall ?? '--'}, the peak put-vanna strike — that's where a vol spike would have the largest hedging impact.` : ` Peak call-vanna strike is ${callWall ?? '--'} and peak put-vanna strike is ${putWall ?? '--'}.`}`,
    }
  }
  return {
    tone: 'neutral', icon: 'ℹ',
    text: `Net VEX is roughly flat (${netVexCr} Cr) — dealer delta-hedging flow is not meaningfully sensitive to IV changes right now. Peak call-vanna strike is ${callWall ?? '--'} and peak put-vanna strike is ${putWall ?? '--'}.`,
  }
}

export default function VannaExposureSection() {
  const symbol = useMarketStore(s => s.symbol)
  const vex = useAnalyticsStore(s => s.vex)
  const setVex = useAnalyticsStore(s => s.setVex)
  const setError = useAnalyticsStore(s => s.setError)
  // VEX doesn't carry a spot field — read it from the shared spot poller.
  const spot = useSharedSpot(symbol)
  const [hoverStrike, setHoverStrike] = useState(null)

  const refresh = useCallback(async () => {
    try {
      const data = await fetchVex(symbol)
      setVex(data)
      setError(null)
    } catch (e) {
      setError(e.message)
    }
  }, [symbol, setVex, setError])

  useEffect(() => {
    refresh()
    // Backend only recomputes VEX every 180s (fetch_greeks_all job) — 20s
    // polling gives ~9x headroom for responsiveness without 36x oversampling.
    const stop = pollWhileVisible(refresh, 20000)
    return stop
  }, [refresh])

  if (!vex) return <LoadingSkeleton label={`Vanna Exposure — ${symbol}`} />

  const rows = groupByStrike(vex.profile, 'vex')
  const { callWall, putWall } = computeWalls(rows)
  const band = vex.band || null
  const chartSpot = vex.spot ?? spot ?? band?.spot ?? null

  const insight = buildInsight(vex, callWall, putWall)

  const zones = [
    callWall && { label: 'Peak Call Vanna', value: callWall, color: 'var(--instrument-call-text)', side: 'above' },
    putWall && { label: 'Peak Put Vanna', value: putWall, color: 'var(--instrument-put-text)', side: 'below' },
  ].filter(Boolean)

  const tableRows = rows.map(r => ({ ...r, net: (r.call || 0) - (r.put || 0) }))

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '0.6rem' }}>
      <div className="glass-panel panel panel--compact">
        <PanelHeader
          title={<>Vanna Exposure {vex.live === false && <span style={{ color: 'var(--color-warning)' }}>(last snapshot)</span>}</>}
          right={<SignalBadge text={vex.net_vex > 0 ? 'NET POSITIVE' : vex.net_vex < 0 ? 'NET NEGATIVE' : 'FLAT'} tone={insight?.tone || 'neutral'} />}
        />
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(110px, 1fr))', gap: '0.75rem' }}>
          <AnalyticsMetric label="Net VEX" value={fmtCr(vex.net_vex)} color={vex.net_vex >= 0 ? 'var(--signal-bullish)' : 'var(--signal-bearish)'} hero />
          <AnalyticsMetric label="Call VEX" value={fmtCr(vex.call_vex)} color="var(--instrument-call)" />
          <AnalyticsMetric label="Put VEX" value={fmtCr(vex.put_vex)} color="var(--instrument-put)" />
          <AnalyticsMetric label="Peak Call Vanna" value={callWall ?? '--'} color="var(--instrument-call)" />
          <AnalyticsMetric label="Peak Put Vanna" value={putWall ?? '--'} color="var(--instrument-put)" />
          <AnalyticsMetric label="Days to Expiry" value={vex.days_to_expiry ?? '--'} />
        </div>
      </div>

      {vex.profile?.length > 0 && (
        <div className="glass-panel glass-panel--primary panel panel--compact">
          <PanelHeader title="Vanna Intensity Map — Net Exposure by Strike" />
          <StrikeHeatmap data={netByStrike(vex.profile, 'vex')} activeStrike={hoverStrike} onHoverStrike={setHoverStrike} />
          <PanelHeader title="Call vs Put Detail — hover the strip above to locate a strike here" style={{ marginTop: '0.9rem' }} />
          <StrikeProfileChart
            profile={vex.profile}
            valueKey="vex"
            height={220}
            activeStrike={hoverStrike}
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
          <PanelHeader title="Vanna Concentration Map" style={{ marginBottom: '0.2rem' }} />
          <ZoneRuler spot={spot} zones={zones} />
        </div>
      )}

      {insight && <InsightBanner text={insight.text} tone={insight.tone} icon={insight.icon} />}

      {tableRows.length > 0 && (
        <div className="glass-panel panel panel--compact">
          <PanelHeader title="Strike-Level VEX" />
          <StrikeDataTable
            defaultSortKey="net"
            exportName={`${symbol}_vanna_exposure`}
            columns={greekTableColumns('VEX')}
            rows={tableRows}
          />
        </div>
      )}
    </div>
  )
}
