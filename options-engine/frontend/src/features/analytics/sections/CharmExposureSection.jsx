import React, { useCallback, useEffect, useState } from 'react'
import useMarketStore from '../../../stores/marketStore'
import useAnalyticsStore from '../../../stores/analyticsStore'
import { pollWhileVisible } from '../../../utils/pollWhileVisible'
import { fetchCharm } from '../../../services/analyticsApi'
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

function buildInsight(charm, daysToExpiry, peakCall, peakPut) {
  if (!charm) return null
  const netCr = ((charm.net_charm || 0) / 10000000).toFixed(2)
  const dte = daysToExpiry
  const magnitude = dte != null && dte <= 1
    ? 'Charm effects are near maximum intensity — dealer hedge rebalancing from time decay accelerates sharply into expiry.'
    : dte != null && dte <= 3
      ? 'Charm effects are building meaningfully as expiry nears — expect hedging flow to pick up pace over the next few sessions.'
      : 'Charm effects are still small this far from expiry — time-decay-driven hedging flow will intensify as days_to_expiry approaches 0.'

  const sign = (charm.net_charm || 0) >= 0
  const tone = dte != null && dte <= 1 ? 'warn' : sign ? 'bullish' : 'bearish'
  const direction = sign
    ? `net charm is POSITIVE (${netCr} Cr) — as time passes, dealer delta hedging skews toward buying pressure`
    : `net charm is NEGATIVE (${netCr} Cr) — as time passes, dealer delta hedging skews toward selling pressure`

  return {
    tone,
    icon: dte != null && dte <= 1 ? '⚠' : '⏱',
    text: `Charm measures how dealer delta-hedging shifts purely from the passage of time (theta of delta): ${direction}. ${magnitude} Peak call charm sits at ${peakCall ?? '--'} and peak put charm at ${peakPut ?? '--'} — watch these strikes for accelerating rebalancing flow as ${dte ?? '--'} ${Number(dte) === 1 ? 'day' : 'days'} to expiry counts down.`,
  }
}

export default function CharmExposureSection() {
  const symbol = useMarketStore(s => s.symbol)
  const charm = useAnalyticsStore(s => s.charm)
  const setCharm = useAnalyticsStore(s => s.setCharm)
  const setError = useAnalyticsStore(s => s.setError)
  // Charm has no spot field of its own — read it from the shared spot poller.
  const spot = useSharedSpot(symbol)
  const [hoverStrike, setHoverStrike] = useState(null)

  const refresh = useCallback(async () => {
    try {
      const data = await fetchCharm(symbol)
      setCharm(data)
      setError(null)
    } catch (e) {
      setError(e.message)
    }
  }, [symbol, setCharm, setError])

  useEffect(() => {
    refresh()
    // Backend only recomputes Charm every 180s (fetch_greeks_all job) — 20s
    // polling gives ~9x headroom for responsiveness without 36x oversampling.
    const stop = pollWhileVisible(refresh, 20000)
    return stop
  }, [refresh])

  if (!charm) return <LoadingSkeleton label={`Charm Exposure — ${symbol}`} />

  const groupedRows = groupByStrike(charm.profile, 'charm')
  const { callWall: peakCall, putWall: peakPut } = computeWalls(groupedRows, true)
  const band = charm.band || null
  const chartSpot = charm.spot ?? spot ?? band?.spot ?? null

  const insight = buildInsight(charm, charm.days_to_expiry, peakCall, peakPut)

  const zones = [
    peakCall != null && { label: 'Peak Call Charm', value: peakCall, color: 'var(--instrument-call-text)', side: 'above' },
    peakPut != null && { label: 'Peak Put Charm', value: peakPut, color: 'var(--instrument-put-text)', side: 'below' },
  ].filter(Boolean)

  const tableRows = groupedRows.map(r => ({ ...r, net: (r.call || 0) - (r.put || 0) }))

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '0.6rem' }}>
      <div className="glass-panel panel panel--compact">
        <PanelHeader
          title={<>Charm Exposure {charm.live === false && <span style={{ color: 'var(--color-warning)' }}>(last snapshot)</span>}</>}
          right={<SignalBadge text={charm.net_charm > 0 ? 'NET POSITIVE' : charm.net_charm < 0 ? 'NET NEGATIVE' : 'FLAT'} tone={insight?.tone || 'neutral'} />}
        />
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(110px, 1fr))', gap: '0.75rem' }}>
          <AnalyticsMetric label="Net Charm" value={fmtCr(charm.net_charm)} color={charm.net_charm >= 0 ? 'var(--signal-bullish)' : 'var(--signal-bearish)'} hero />
          <AnalyticsMetric label="Call Charm" value={fmtCr(charm.call_charm)} color="var(--instrument-call)" />
          <AnalyticsMetric label="Put Charm" value={fmtCr(charm.put_charm)} color="var(--instrument-put)" />
          <AnalyticsMetric label="Peak Call Charm" value={peakCall ?? '--'} color="var(--instrument-call)" />
          <AnalyticsMetric label="Peak Put Charm" value={peakPut ?? '--'} color="var(--instrument-put)" />
          <AnalyticsMetric label="Days to Expiry" value={charm.days_to_expiry ?? '--'} />
        </div>
      </div>

      {charm.profile?.length > 0 && (
        <div className="glass-panel glass-panel--primary panel panel--compact">
          <PanelHeader title="Decay Heatmap — Net Hedging Pressure by Strike" />
          <StrikeHeatmap data={netByStrike(charm.profile, 'charm')} activeStrike={hoverStrike} onHoverStrike={setHoverStrike} />
          <PanelHeader title="Call vs Put Detail — hover the strip above to locate a strike here" style={{ marginTop: '0.9rem' }} />
          <StrikeProfileChart
            profile={charm.profile}
            valueKey="charm"
            height={220}
            activeStrike={hoverStrike}
            spotX={chartSpot}
            band={band}
            referenceLines={[
              peakCall != null && { x: peakCall, label: `CC ${peakCall}`, color: 'var(--instrument-call-text)' },
              peakPut != null && { x: peakPut, label: `PC ${peakPut}`, color: 'var(--instrument-put-text)' },
            ].filter(Boolean)}
          />
        </div>
      )}

      {spot != null && zones.length > 0 && (
        <div className="glass-panel panel panel--flush">
          <PanelHeader title="Charm Concentration Map" style={{ marginBottom: '0.2rem' }} />
          <ZoneRuler spot={spot} zones={zones} />
        </div>
      )}

      {insight && <InsightBanner text={insight.text} tone={insight.tone} icon={insight.icon} />}

      {tableRows.length > 0 && (
        <div className="glass-panel panel panel--compact">
          <PanelHeader title="Strike-Level Charm" />
          <StrikeDataTable
            defaultSortKey="net"
            exportName={`${symbol}_charm_exposure`}
            columns={greekTableColumns('Charm')}
            rows={tableRows}
          />
        </div>
      )}
    </div>
  )
}
