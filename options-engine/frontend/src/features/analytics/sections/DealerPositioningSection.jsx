import React, { useCallback, useEffect, useState } from 'react'
import useMarketStore from '../../../stores/marketStore'
import useAnalyticsStore from '../../../stores/analyticsStore'
import { pollWhileVisible } from '../../../utils/pollWhileVisible'
import { fetchDealerPositioning, fetchDex, fetchThetaVega } from '../../../services/analyticsApi'
import AnalyticsMetric from '../AnalyticsMetric'
import RadialGauge from '../RadialGauge'
import SignalBadge from '../SignalBadge'
import StrikeProfileChart from '../StrikeProfileChart'
import ZoneRuler from '../ZoneRuler'
import InsightBanner from '../InsightBanner'
import LoadingSkeleton from '../LoadingSkeleton'
import useSharedSpot from '../useSharedSpot'
import { fmtCr } from '../greekUtils'
import { MetricGrid } from '../../../components/ui/Metric'

// IFS is clamped to [-10, +10] in eife_engine.py; map to a 0-100 gauge.
function ifsToGaugePct(ifs) {
  if (ifs == null) return null
  return ((ifs + 10) / 20) * 100
}

// Greeks Summary card row — one dealer-side aggregate exposure per Greek.
// Positive/negative framing follows this codebase's existing convention
// (bullish=teal, bearish=orange) rather than raw sign, since "positive Rs"
// isn't inherently good or bad without knowing which side of the trade
// dealers are on for that Greek.
function GreekStat({ label, value, tone }) {
  const color = tone === 'up' ? 'var(--signal-bullish)' : tone === 'down' ? 'var(--signal-bearish)' : '#94A3B8'
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '0.15rem', minWidth: '90px' }}>
      <span style={{ fontSize: 'var(--type-label)', color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.06em' }}>{label}</span>
      <span style={{ fontFamily: 'var(--font-mono)', fontSize: 'var(--type-body)', fontWeight: 700, color }}>{value}</span>
    </div>
  )
}

export default function DealerPositioningSection() {
  const symbol = useMarketStore(s => s.symbol)
  const dp = useAnalyticsStore(s => s.dealerPositioning)
  const setDealerPositioning = useAnalyticsStore(s => s.setDealerPositioning)
  const setError = useAnalyticsStore(s => s.setError)
  // Net Delta/Theta/Vega aren't part of the EIFE payload (that's the
  // composite signal, not a Greeks aggregate) — fetched separately from the
  // dedicated DEX and Theta/Vega endpoints, same live cache/job cycle as
  // Net GEX (already in dp.context), so all four Greeks stay in sync.
  const [greeksSummary, setGreeksSummary] = useState(null)
  const spot = useSharedSpot(symbol)

  const refresh = useCallback(async () => {
    try {
      const data = await fetchDealerPositioning(symbol)
      setDealerPositioning(data)
      setError(null)
    } catch (e) {
      setError(e.message)
    }
  }, [symbol, setDealerPositioning, setError])

  const refreshGreeks = useCallback(async () => {
    try {
      const [dex, thetaVega] = await Promise.all([fetchDex(symbol), fetchThetaVega(symbol)])
      setGreeksSummary({ dex, thetaVega })
    } catch (e) {
      // Greeks summary is supplementary to the main IFS/pillar-votes display
      // above — a fetch failure here shouldn't blank out the whole page.
      setGreeksSummary(null)
    }
  }, [symbol])

  useEffect(() => {
    refresh()
    // Backend only recomputes EIFE every 180s (compute_eife_all job) — 20s
    // polling gives ~9x headroom for responsiveness without 36x oversampling.
    const stop = pollWhileVisible(refresh, 20000)
    return stop
  }, [refresh])

  useEffect(() => {
    refreshGreeks()
    // Same 180s backend job cycle (compute_all_vex_dex runs alongside EIFE) —
    // same 20s polling cadence as the main refresh above.
    const stop = pollWhileVisible(refreshGreeks, 20000)
    return stop
  }, [refreshGreeks])

  if (!dp) return <LoadingSkeleton label={`Dealer Positioning — ${symbol}`} />

  const votes = Object.entries(dp.pillar_votes || {})
  const gaugeColor = dp.signal === 'BULLISH' ? 'var(--signal-bullish)' : dp.signal === 'BEARISH' ? 'var(--signal-bearish)' : '#94A3B8'

  // context/explainability/gex_profile are computed by the EIFE engine on
  // every cycle but were previously discarded by this page — the engine's
  // own reasoning (explainability.summary) is a better "why" than anything
  // we could re-derive client-side, so surface it directly.
  const context = dp.context || {}
  const exp = dp.explainability || {}
  const gexRows = (dp.gex_profile || []).map(p => ({ strike: p.strike, call: p.call_gex || 0, put: p.put_gex || 0 }))

  const zones = [
    context.max_pain_strike && { label: 'Max Pain', value: context.max_pain_strike, color: '#94A3B8', side: 'above' },
    context.pin_strike && { label: 'Pin Strike', value: context.pin_strike, color: '#D69E2E', side: 'below' },
  ].filter(Boolean)
  // Battleground zone: the region between max pain and pin strike, where
  // dealer hedging flows most directly contest price — a genuine SpotGamma-
  // style concept, derivable here since both reference points are present.
  const battleground = context.max_pain_strike && context.pin_strike
    ? { lo: Math.min(context.max_pain_strike, context.pin_strike), hi: Math.max(context.max_pain_strike, context.pin_strike) }
    : null

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '0.6rem' }}>
      <div className="glass-panel panel panel--compact">
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.6rem' }}>
          <div style={{ fontSize: 'var(--type-micro)', color: 'var(--text-muted)', letterSpacing: '0.08em', textTransform: 'uppercase' }}>
            Dealer Positioning {!dp.live && <span style={{ color: '#DD6B20' }}>(last snapshot)</span>}
          </div>
          <SignalBadge text={dp.signal} />
        </div>

        <div style={{ display: 'flex', gap: '1.5rem', alignItems: 'center', flexWrap: 'wrap' }}>
          <RadialGauge value={ifsToGaugePct(dp.ifs)} label="Institutional Flow" color={gaugeColor} />
          <MetricGrid min={140} style={{ flex: 1, minWidth: '160px' }}>
            <AnalyticsMetric label="IFS (raw, -10 to +10)" value={dp.ifs != null ? dp.ifs.toFixed(2) : '--'} color={gaugeColor} hero />
            <AnalyticsMetric label="Confidence" value={dp.confidence != null ? `${dp.confidence.toFixed(0)}%` : '--'} />
            <AnalyticsMetric label="Gamma Regime" value={context.gamma_regime || '--'} />
            <AnalyticsMetric label="Net GEX" value={fmtCr(context.net_gex)} color={context.net_gex >= 0 ? 'var(--signal-bullish)' : 'var(--signal-bearish)'} />
          </MetricGrid>
        </div>
      </div>

      {exp.summary && (
        <InsightBanner
          text={exp.summary}
          tone={dp.signal === 'BULLISH' ? 'bullish' : dp.signal === 'BEARISH' ? 'bearish' : 'neutral'}
          icon="🧠"
        />
      )}

      {greeksSummary && (
        <div className="glass-panel panel panel--compact">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', marginBottom: '0.6rem' }}>
            <div style={{ fontSize: 'var(--type-micro)', color: 'var(--text-muted)', letterSpacing: '0.08em', textTransform: 'uppercase' }}>
              Greeks Exposure Summary
            </div>
            <div style={{ fontSize: 'var(--type-label)', color: 'var(--text-muted)' }} title="AngelOne's optionGreek feed does not provide Rho.">
              Aggregate dealer-side $ exposure across the chain · Rho unavailable
            </div>
          </div>
          <div style={{ display: 'flex', gap: '1.5rem', flexWrap: 'wrap' }}>
            <GreekStat label="Net Delta" value={fmtCr(greeksSummary.dex.net_dex)} tone={greeksSummary.dex.net_dex >= 0 ? 'up' : 'down'} />
            <GreekStat label="Net Gamma" value={fmtCr(context.net_gex)} tone={context.net_gex >= 0 ? 'up' : 'down'} />
            <GreekStat label="Net Theta" value={fmtCr(greeksSummary.thetaVega.net_theta)} tone={greeksSummary.thetaVega.net_theta >= 0 ? 'up' : 'down'} />
            <GreekStat label="Net Vega" value={fmtCr(greeksSummary.thetaVega.net_vega)} tone={greeksSummary.thetaVega.net_vega >= 0 ? 'up' : 'down'} />
          </div>
        </div>
      )}

      {exp.confidence_breakdown && (
        <div className="glass-panel panel panel--compact">
          <div style={{ fontSize: 'var(--type-micro)', color: 'var(--text-muted)', letterSpacing: '0.08em', textTransform: 'uppercase', marginBottom: '0.6rem' }}>
            Confidence Breakdown
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(110px, 1fr))', gap: '0.75rem' }}>
            <AnalyticsMetric label="Agreement" value={exp.confidence_breakdown.agreement?.toFixed(2) ?? '--'} />
            <AnalyticsMetric label="Evidence" value={exp.confidence_breakdown.evidence?.toFixed(2) ?? '--'} />
            <AnalyticsMetric label="Base" value={exp.confidence_breakdown.base_confidence != null ? `${exp.confidence_breakdown.base_confidence.toFixed(0)}%` : '--'} />
            <AnalyticsMetric
              label="RVOL Impact"
              value={exp.confidence_breakdown.rvol_impact != null ? `${exp.confidence_breakdown.rvol_impact >= 0 ? '+' : ''}${(exp.confidence_breakdown.rvol_impact * 100).toFixed(1)}%` : '--'}
              color={(exp.confidence_breakdown.rvol_impact || 0) >= 0 ? 'var(--signal-bullish)' : 'var(--signal-bearish)'}
            />
            <AnalyticsMetric
              label="HHI Impact"
              value={exp.confidence_breakdown.hhi_impact != null ? `${exp.confidence_breakdown.hhi_impact >= 0 ? '+' : ''}${(exp.confidence_breakdown.hhi_impact * 100).toFixed(1)}%` : '--'}
              color={(exp.confidence_breakdown.hhi_impact || 0) >= 0 ? 'var(--signal-bullish)' : 'var(--signal-bearish)'}
            />
            <AnalyticsMetric
              label="ΔOI Impact"
              value={exp.confidence_breakdown.net_oi_delta_impact != null ? `${exp.confidence_breakdown.net_oi_delta_impact >= 0 ? '+' : ''}${(exp.confidence_breakdown.net_oi_delta_impact * 100).toFixed(1)}%` : '--'}
              color={(exp.confidence_breakdown.net_oi_delta_impact || 0) >= 0 ? 'var(--signal-bullish)' : 'var(--signal-bearish)'}
            />
          </div>
        </div>
      )}

      {gexRows.length > 0 && (
        <div className="glass-panel glass-panel--primary panel panel--compact">
          <div style={{ fontSize: 'var(--type-micro)', color: 'var(--text-muted)', letterSpacing: '0.08em', textTransform: 'uppercase', marginBottom: '0.6rem' }}>
            Gamma Zones — Call vs Put GEX by Strike
          </div>
          <StrikeProfileChart
            rows={gexRows}
            referenceX={context.max_pain_strike}
            referenceLabel="Max Pain"
            height={220}
          />
        </div>
      )}

      {zones.length > 0 && (
        <div className="glass-panel panel panel--flush">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', marginBottom: '0.2rem' }}>
            <div style={{ fontSize: 'var(--type-micro)', color: 'var(--text-muted)', letterSpacing: '0.08em', textTransform: 'uppercase' }}>
              Pin Strike / Max Pain Map
            </div>
            {battleground && (
              <div style={{ fontSize: 'var(--type-micro)', color: '#D69E2E', fontFamily: 'var(--font-mono)' }}>
                Battleground zone: {battleground.lo}–{battleground.hi}
              </div>
            )}
          </div>
          <ZoneRuler
            spot={spot ?? (context.pin_strike ?? context.max_pain_strike)}
            zones={zones}
          />
        </div>
      )}

      {votes.length > 0 && (
        <div className="glass-panel panel panel--compact">
          <div style={{ fontSize: 'var(--type-micro)', color: 'var(--text-muted)', letterSpacing: '0.08em', textTransform: 'uppercase', marginBottom: '0.6rem' }}>
            Pillar Votes
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: '0.4rem' }}>
            {votes.map(([pillar, vote]) => {
              const v = vote?.vote || 'NEUTRAL'
              return (
                <div key={pillar} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: 'var(--type-label)', gap: '0.5rem' }}>
                  <span style={{ color: '#94A3B8', textTransform: 'capitalize', whiteSpace: 'nowrap' }}>{pillar.replace(/_/g, ' ')}</span>
                  <span style={{ color: 'var(--text-muted)', fontSize: 'var(--type-micro)', flex: 1, textAlign: 'right' }}>{vote?.reason || ''}</span>
                  <SignalBadge text={v} />
                </div>
              )
            })}
          </div>
        </div>
      )}
    </div>
  )
}
