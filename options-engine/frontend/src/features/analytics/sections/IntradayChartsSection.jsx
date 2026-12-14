import React, { useCallback, useEffect, useState } from 'react'
import { ResponsiveContainer, LineChart, AreaChart, CartesianGrid, XAxis, YAxis, Tooltip, Line, Area, Legend } from 'recharts'
import useMarketStore from '../../../stores/marketStore'
import useAnalyticsStore from '../../../stores/analyticsStore'
import { pollWhileVisible } from '../../../utils/pollWhileVisible'
import { fetchFlowHistory } from '../../../services/analyticsApi'
import LoadingSkeleton from '../LoadingSkeleton'
import AnalyticsMetric from '../AnalyticsMetric'
import InsightBanner from '../InsightBanner'
import FullscreenPanel from '../FullscreenPanel'
import { flowBuildupTone } from '../lexicon'

// flow_history snapshots land roughly every ~180s — these aren't true 1m/5m/15m
// candles, so the control is honestly labeled as a lookback window (mapped to a
// `limit` row count) rather than implying tick-level bars that don't exist.
const LOOKBACK_OPTIONS = [
  { label: 'Last 1h', value: 20 },
  { label: 'Last 4h', value: 80 },
  { label: 'Last 8h', value: 160 },
]

const BUILDUP_TONE_COLORS = { bullish: '#5CD68A', bearish: '#E89191' }

export default function IntradayChartsSection() {
  const symbol = useMarketStore(s => s.symbol)
  const setError = useAnalyticsStore(s => s.setError)

  const [limit, setLimit] = useState(80)
  const [history, setHistory] = useState(null)

  const refresh = useCallback(async () => {
    try {
      const data = await fetchFlowHistory(symbol, limit)
      setHistory(data)
      setError(null)
    } catch (e) {
      setError(e.message)
    }
  }, [symbol, limit, setError])

  useEffect(() => {
    refresh()
    // flow_history snapshots land roughly every ~180s (see comment above) —
    // 20s polling gives headroom without 36x oversampling.
    const stop = pollWhileVisible(refresh, 20000)
    return stop
  }, [refresh])

  if (!history) return <LoadingSkeleton label={`Intraday Charts — ${symbol}`} />

  // Rows arrive most-recent-first (ORDER BY computed_at DESC) — reverse to
  // chronological order for left-to-right time-series charts.
  const rows = [...(history.history || [])].reverse()
  const chartData = rows.map(r => ({
    time: r.computed_at ? String(r.computed_at).slice(11, 16) : '',
    callOi: r.call_oi,
    putOi: r.put_oi,
    pcr: r.pcr,
    atmIv: r.atm_iv,
    buildup: r.buildup,
  }))

  // Client-side OI-shift detection: compare latest total chain OI against the
  // point ~15 minutes back (flow_history snapshots land every ~180s, so ~5 rows).
  const ROWS_PER_15MIN = 5
  let shiftBadge = null
  if (chartData.length > ROWS_PER_15MIN) {
    const latest = chartData[chartData.length - 1]
    const past = chartData[chartData.length - 1 - ROWS_PER_15MIN]
    const latestTotal = (latest.callOi || 0) + (latest.putOi || 0)
    const pastTotal = (past.callOi || 0) + (past.putOi || 0)
    if (pastTotal > 0) {
      const pctChange = ((latestTotal - pastTotal) / pastTotal) * 100
      if (Math.abs(pctChange) >= 5) {
        shiftBadge = { direction: pctChange > 0 ? 'UP' : 'DOWN', pct: Math.round(pctChange * 100) / 100 }
      }
    }
  }

  const latest = chartData[chartData.length - 1]
  const introInsight = shiftBadge
    ? {
        text: `Total chain OI has moved ${shiftBadge.direction === 'UP' ? 'up' : 'down'} ${Math.abs(shiftBadge.pct)}% over roughly the last 15 minutes — a sudden shift worth watching alongside price.`,
        tone: 'warn',
      }
    : latest?.buildup && latest.buildup !== 'NEUTRAL'
      ? {
          text: `Latest snapshot shows ${latest.buildup.replace(/_/g, ' ').toLowerCase()} buildup — a ${flowBuildupTone(latest.buildup) === 'bullish' ? 'bullish-leaning' : 'bearish-leaning'} signal from OI/price positioning.`,
          tone: flowBuildupTone(latest.buildup) === 'bullish' ? 'bullish' : 'bearish',
        }
      : null

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '0.6rem' }}>
      <div className="glass-panel panel panel--compact">
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.6rem', flexWrap: 'wrap', gap: '0.5rem' }}>
          <div style={{ fontSize: 'var(--type-micro)', color: 'var(--text-muted)', letterSpacing: '0.08em', textTransform: 'uppercase' }}>
            Intraday Charts
          </div>
          {shiftBadge && (
            <span style={{
              display: 'inline-flex', alignItems: 'center', gap: '0.3rem',
              padding: '0.25rem 0.6rem', borderRadius: '999px',
              background: shiftBadge.direction === 'UP' ? 'rgba(92,214,138,0.1)' : 'rgba(232,145,145,0.1)',
              border: `1px solid ${shiftBadge.direction === 'UP' ? 'rgba(92,214,138,0.3)' : 'rgba(232,145,145,0.3)'}`,
              color: shiftBadge.direction === 'UP' ? 'var(--signal-bullish)' : 'var(--signal-bearish)',
              fontFamily: 'var(--font-mono)', fontSize: 'var(--type-label)', fontWeight: 700,
            }}>
              Sudden OI Shift — {shiftBadge.direction} {Math.abs(shiftBadge.pct)}%
            </span>
          )}
        </div>
        <div style={{ display: 'flex', gap: '0.4rem' }}>
          {LOOKBACK_OPTIONS.map(opt => (
            <button key={opt.value} onClick={() => setLimit(opt.value)} style={{
              fontSize: 'var(--type-label)', padding: '0.3rem 0.6rem', borderRadius: '6px', cursor: 'pointer',
              fontFamily: 'var(--font-mono)',
              background: limit === opt.value ? 'rgba(201,180,115,0.15)' : 'rgba(255,255,255,0.03)',
              border: `1px solid ${limit === opt.value ? 'rgba(201,180,115,0.4)' : 'var(--color-border)'}`,
              color: limit === opt.value ? 'var(--color-warning)' : '#94A3B8',
            }}>
              {opt.label}
            </button>
          ))}
        </div>
        <div style={{ fontSize: 'var(--type-label)', color: 'var(--text-muted)', marginTop: '0.4rem' }}>
          Snapshots land roughly every 3 minutes — window shown is a lookback of recent snapshots, not fixed 1m/5m/15m candles.
        </div>
        {latest && (
          <div style={{ marginTop: '0.75rem' }}>
            <AnalyticsMetric label="Latest PCR" value={latest.pcr != null ? latest.pcr.toFixed(3) : '--'} hero />
          </div>
        )}
      </div>

      {introInsight && <InsightBanner text={introInsight.text} tone={introInsight.tone} icon="⏱️" />}

      {chartData.length === 0 ? (
        <div className="glass-panel panel panel--spacious" style={{textAlign: 'center', color: 'var(--text-muted)', fontSize: 'var(--type-label)'}}>
          No flow history yet — accumulates through the trading session.
        </div>
      ) : (
        <>
          <ChartPanel title="Total Call OI / Put OI">
            <ComposedOiChart data={chartData} />
          </ChartPanel>

          <ChartPanel title="PCR (Put-Call Ratio)">
            <ResponsiveContainer width="100%" height={200}>
              <LineChart data={chartData} syncId="intraday-time">
                <CartesianGrid strokeDasharray="3 3" stroke="rgba(255,255,255,0.05)" />
                <XAxis dataKey="time" tick={{ fontSize: 11, fill: '#8A9CB5' }} />
                <YAxis tick={{ fontSize: 11, fill: '#8A9CB5' }} domain={['auto', 'auto']} />
                <Tooltip contentStyle={{ background: 'var(--color-bg-primary)', border: '1px solid rgba(255,255,255,0.08)', fontSize: 'var(--type-label)' }} />
                <Line dataKey="pcr" name="PCR" stroke="#C9B473" strokeWidth={2} dot={false} />
              </LineChart>
            </ResponsiveContainer>
          </ChartPanel>

          <ChartPanel title="IV (ATM)">
            <ResponsiveContainer width="100%" height={200}>
              <LineChart data={chartData} syncId="intraday-time">
                <CartesianGrid strokeDasharray="3 3" stroke="rgba(255,255,255,0.05)" />
                <XAxis dataKey="time" tick={{ fontSize: 11, fill: '#8A9CB5' }} />
                <YAxis tick={{ fontSize: 11, fill: '#8A9CB5' }} domain={['auto', 'auto']} />
                <Tooltip contentStyle={{ background: 'var(--color-bg-primary)', border: '1px solid rgba(255,255,255,0.08)', fontSize: 'var(--type-label)' }} />
                <Line dataKey="atmIv" name="ATM IV %" stroke="#A78BFA" strokeWidth={2} dot={false} />
              </LineChart>
            </ResponsiveContainer>
          </ChartPanel>

          <ChartPanel title="Buildup Over Time">
            <BuildupStrip data={chartData} />
          </ChartPanel>
        </>
      )}
    </div>
  )
}

// Fullscreen-capable wrapper — this page renders 4 charts back to back, the
// clearest case on the platform for isolating one to read up close.
const ChartPanel = FullscreenPanel

function ComposedOiChart({ data }) {
  return (
    <ResponsiveContainer width="100%" height={220}>
      <AreaChart data={data} syncId="intraday-time">
        <CartesianGrid strokeDasharray="3 3" stroke="rgba(255,255,255,0.05)" />
        <XAxis dataKey="time" tick={{ fontSize: 11, fill: '#8A9CB5' }} />
        {/* Call/Put OI sit on a large non-zero baseline with small relative
            swings intraday -- without an explicit domain, Recharts defaults
            to including 0 and the real movement reads as flat. Same fix as
            this file's own PCR/ATM IV charts above and FuturesOiSection. */}
        <YAxis tick={{ fontSize: 11, fill: '#8A9CB5' }} domain={['auto', 'auto']} tickFormatter={v => v >= 1e5 ? `${(v / 1e5).toFixed(1)}L` : v} />
        <Tooltip contentStyle={{ background: 'var(--color-bg-primary)', border: '1px solid rgba(255,255,255,0.08)', fontSize: 'var(--type-label)' }} />
        <Legend wrapperStyle={{ fontSize: 'var(--type-label)' }} />
        <Area type="monotone" dataKey="callOi" name="Call OI" stroke="#4FD1C5" fill="rgba(79,209,197,0.15)" strokeWidth={2} />
        <Area type="monotone" dataKey="putOi" name="Put OI" stroke="#DD6B20" fill="rgba(221,107,32,0.15)" strokeWidth={2} />
      </AreaChart>
    </ResponsiveContainer>
  )
}

function BuildupStrip({ data }) {
  return (
    <div>
      <div style={{ display: 'flex', alignItems: 'flex-end', gap: '2px', height: '60px' }}>
        {data.map((d, i) => (
          <div
            key={i}
            title={`${d.time}: ${d.buildup || '--'}`}
            style={{
              flex: 1, height: '100%', minWidth: '2px', borderRadius: '2px',
              background: BUILDUP_TONE_COLORS[flowBuildupTone(d.buildup)] || '#64748B',
              opacity: d.buildup ? 0.85 : 0.2,
            }}
          />
        ))}
      </div>
      <div style={{ display: 'flex', gap: '0.75rem', flexWrap: 'wrap', marginTop: '0.6rem' }}>
        <LegendDot color="#5CD68A" label="Bullish (Fresh Buy / Short Cover / Put Covering)" />
        <LegendDot color="#E89191" label="Bearish (Fresh Sell / Profit Booking / Put Buying)" />
        <LegendDot color="#8A9CB5" label="Other / Neutral" />
      </div>
    </div>
  )
}

function LegendDot({ color, label }) {
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: '0.35rem', fontSize: 'var(--type-micro)', color: '#94A3B8' }}>
      <span style={{ width: '8px', height: '8px', borderRadius: '2px', background: color }} />
      {label}
    </div>
  )
}
