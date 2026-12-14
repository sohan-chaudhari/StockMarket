import React, { useCallback, useEffect, useState } from 'react'
import { ResponsiveContainer, ComposedChart, CartesianGrid, XAxis, YAxis, Tooltip, Line } from 'recharts'
import useMarketStore from '../../../stores/marketStore'
import useAnalyticsStore from '../../../stores/analyticsStore'
import { pollWhileVisible } from '../../../utils/pollWhileVisible'
import { fetchIvRank, fetchFlowHistory } from '../../../services/analyticsApi'
import AnalyticsMetric from '../AnalyticsMetric'
import RadialGauge from '../RadialGauge'
import SignalBadge from '../SignalBadge'
import InsightBanner from '../InsightBanner'
import LoadingSkeleton from '../LoadingSkeleton'

const IV_REGIME_STYLE = {
  IV_EXPANSION: {
    color: '#4FD1C5', arrow: '↑',
    headline: 'IV Expanding', caption: 'vols repricing higher',
  },
  IV_CRUSH: {
    color: '#DD6B20', arrow: '↓',
    headline: 'IV Crush', caption: 'vols collapsing',
  },
  STABLE: {
    color: 'var(--text-muted)', arrow: '→',
    headline: 'IV Stable', caption: 'no notable rate-of-change',
  },
}

function IvRegimeBadge({ ivRegime }) {
  if (!ivRegime || !ivRegime.regime) return null
  const style = IV_REGIME_STYLE[ivRegime.regime] || IV_REGIME_STYLE.STABLE
  const hasDetail = ivRegime.current_iv != null && ivRegime.reference_iv != null
  const pctChange = ivRegime.pct_change

  return (
    <div
      title={hasDetail
        ? `Current ATM IV ${ivRegime.current_iv}% vs reference ${ivRegime.reference_iv}% over last ${ivRegime.window ?? 5} snapshots`
        : 'Insufficient intraday history yet to compute rate-of-change'}
      style={{
        display: 'flex', alignItems: 'center', gap: '0.6rem', padding: '0.6rem 0.9rem',
        borderRadius: '10px', background: `${style.color}14`, border: `1px solid ${style.color}55`,
      }}
    >
      <span style={{ fontSize: '1.1rem', color: style.color, fontWeight: 700, lineHeight: 1 }}>{style.arrow}</span>
      <div style={{ display: 'flex', flexDirection: 'column', gap: '2px' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
          <span style={{ fontFamily: 'var(--font-mono)', fontSize: 'var(--type-sm)', fontWeight: 700, color: style.color, textTransform: 'uppercase', letterSpacing: '0.04em' }}>
            {style.headline}
          </span>
          <span style={{ fontSize: 'var(--type-label)', color: '#94A3B8' }}>{style.caption}</span>
        </div>
        <div style={{ fontFamily: 'var(--font-mono)', fontSize: 'var(--type-micro)', color: 'var(--text-muted)' }}>
          {hasDetail
            ? `${pctChange >= 0 ? '+' : ''}${Number(pctChange).toFixed(1)}% — ${ivRegime.current_iv}% vs ${ivRegime.reference_iv}% (last ${ivRegime.window ?? 5} snapshots)`
            : 'Insufficient intraday history yet'}
        </div>
      </div>
    </div>
  )
}

export default function IVAnalyticsSection() {
  const symbol = useMarketStore(s => s.symbol)
  const ivRank = useAnalyticsStore(s => s.ivRank)
  const setIvRank = useAnalyticsStore(s => s.setIvRank)
  const setError = useAnalyticsStore(s => s.setError)
  const [trend, setTrend] = useState([])
  const [skew, setSkew] = useState(null)

  const refresh = useCallback(async () => {
    try {
      const data = await fetchIvRank(symbol)
      setIvRank(data)
      setError(null)
    } catch (e) {
      setError(e.message)
    }
  }, [symbol, setIvRank, setError])

  const refreshTrend = useCallback(async () => {
    try {
      const data = await fetchFlowHistory(symbol, 100)
      const rows = data.history || []
      const points = rows
        .filter(r => Number(r.atm_iv) > 0)
        .map(r => ({
          t: String(r.computed_at).slice(11, 16),
          iv: Number(r.atm_iv),
        }))
        .reverse()
      setTrend(points)
      // flow_history is ordered most-recent-first (matches load_flow_history's
      // ORDER BY computed_at DESC), and already persists skew_pct/skew_type
      // alongside atm_iv on the same 180s cycle -- calc_iv_skew's put/call
      // skew reading was previously only ever surfaced on FlowSection.jsx
      // (the wrong tab group for a volatility-regime question), and reusing
      // this already-fetched history means no separate live fetch is needed.
      const latest = rows[0]
      if (latest && latest.skew_type) {
        setSkew({ skew_pct: latest.skew_pct, skew_type: latest.skew_type })
      }
    } catch {
      // trend is supplementary — the rank card above still renders without it
    }
  }, [symbol])

  useEffect(() => {
    refresh()
    // IV rank is bound by the 60s VIX fetch / 180s greeks cycle — 20s
    // polling is ample headroom without 12-36x oversampling.
    const stop = pollWhileVisible(refresh, 20000)
    return stop
  }, [refresh])

  useEffect(() => {
    refreshTrend()
    const stop = pollWhileVisible(refreshTrend, 60000)
    return stop
  }, [refreshTrend])

  if (!ivRank) return <LoadingSkeleton label={`IV Analytics — ${symbol}`} />

  const regimeText = ivRank.is_high ? 'HIGH IV' : ivRank.is_low ? 'LOW IV' : 'NORMAL'
  const regimeTone = ivRank.is_high ? 'bearish' : ivRank.is_low ? 'bullish' : 'neutral'

  // Percentile-level read (where current IV sits historically) — distinct from
  // IvRegimeBadge above, which reads rate-of-change (expanding/crushing), not level.
  const percentileInsight = ivRank.iv_percentile != null
    ? {
        text: `Current IV (${ivRank.current_iv}%) is higher than ${Math.round(ivRank.iv_percentile)}% of the last ${ivRank.history_days} trading ${ivRank.history_days === 1 ? 'day' : 'days'} - ${ivRank.is_high ? 'elevated, options are relatively expensive right now' : ivRank.is_low ? 'depressed, options are relatively cheap right now' : 'in a normal historical range'}.`,
        tone: regimeTone,
      }
    : null

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '0.6rem' }}>
      <div className="glass-panel panel panel--compact">
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.6rem' }}>
          <div style={{ fontSize: 'var(--type-micro)', color: 'var(--text-muted)', letterSpacing: '0.08em', textTransform: 'uppercase' }}>
            IV Analytics
          </div>
          <SignalBadge text={regimeText} tone={regimeTone} />
        </div>

        {ivRank.iv_regime && (
          <div style={{ marginBottom: '0.75rem' }}>
            <IvRegimeBadge ivRegime={ivRank.iv_regime} />
          </div>
        )}

        <div style={{ display: 'flex', gap: '1.5rem', alignItems: 'center', flexWrap: 'wrap' }}>
          {/* P9: two gauges for what reads as the same question, side by side with
              no explanation. They answer different ones — rank is position within
              the min-max range, percentile is the share of days below today — so
              each now says so under its label. */}
          <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center' }}>
            <RadialGauge value={ivRank.iv_rank} label="IV Rank" />
            <span
              title={`Where today's ${ivRank.current_iv}% sits between the period low (${ivRank.min_iv}%) and high (${ivRank.max_iv}%) — a 0-100 position in the range, not a count of days.`}
              style={{ fontSize: 'var(--type-micro)', color: 'var(--text-muted)', maxWidth: '130px', textAlign: 'center', lineHeight: 1.4, cursor: 'help' }}
            >
              position in the low–high range
            </span>
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center' }}>
            <RadialGauge value={ivRank.iv_percentile} label="IV Percentile" />
            <span
              title={`Share of the last ${ivRank.history_days} sessions that closed with a lower IV than today's ${ivRank.current_iv}%. A single outlier low IV barely moves rank but moves percentile a lot.`}
              style={{ fontSize: 'var(--type-micro)', color: 'var(--text-muted)', maxWidth: '130px', textAlign: 'center', lineHeight: 1.4, cursor: 'help' }}
            >
              % of days below today
            </span>
          </div>

          <div style={{ flex: 1, minWidth: '200px', display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(110px, 1fr))', gap: '0.75rem' }}>
            <AnalyticsMetric label="Current IV" value={`${ivRank.current_iv}%`} hero />
            <AnalyticsMetric label="History Days" value={ivRank.history_days} />
            <AnalyticsMetric label="Min IV (period)" value={`${ivRank.min_iv}%`} />
            <AnalyticsMetric label="Max IV (period)" value={`${ivRank.max_iv}%`} />
            {skew && (
              <>
                <AnalyticsMetric
                  label="Put/Call Skew"
                  value={skew.skew_pct != null ? `${skew.skew_pct}%` : '--'}
                  color={skew.skew_type === 'STEEP' ? 'var(--signal-bearish)' : skew.skew_type === 'INVERTED' ? 'var(--signal-bullish)' : undefined}
                />
                <AnalyticsMetric label="Skew Type" value={skew.skew_type || '--'} />
              </>
            )}
          </div>
        </div>

        {ivRank.history_days < 20 && (
          <div style={{ marginTop: '0.6rem', fontSize: 'var(--type-label)', color: 'var(--text-muted)' }}>
            Rank/percentile sharpen as more daily IV history accumulates - currently based on {ivRank.history_days} {ivRank.history_days === 1 ? 'day' : 'days'}.
          </div>
        )}
      </div>

      {percentileInsight && <InsightBanner text={percentileInsight.text} tone={percentileInsight.tone} icon="📐" />}

      {trend.length > 1 && (
        <div className="glass-panel panel panel--compact">
          <div style={{ fontSize: 'var(--type-micro)', color: 'var(--text-muted)', letterSpacing: '0.08em', textTransform: 'uppercase', marginBottom: '0.6rem' }}>
            ATM IV Trend — Intraday (3-min snapshots)
          </div>
          <ResponsiveContainer width="100%" height={180}>
            <ComposedChart data={trend}>
              <CartesianGrid strokeDasharray="3 3" stroke="rgba(255,255,255,0.05)" />
              <XAxis dataKey="t" tick={{ fontSize: 11, fill: '#8A9CB5' }} />
              <YAxis domain={['dataMin - 0.5', 'dataMax + 0.5']} tick={{ fontSize: 11, fill: '#8A9CB5' }} tickFormatter={v => `${Number(v).toFixed(1)}%`} />
              <Tooltip contentStyle={{ background: 'var(--color-bg-primary)', border: '1px solid rgba(255,255,255,0.08)', fontSize: 'var(--type-label)' }} formatter={v => `${v}%`} />
              <Line dataKey="iv" name="ATM IV" stroke="#4FD1C5" strokeWidth={2} dot={false} />
            </ComposedChart>
          </ResponsiveContainer>
        </div>
      )}
    </div>
  )
}
