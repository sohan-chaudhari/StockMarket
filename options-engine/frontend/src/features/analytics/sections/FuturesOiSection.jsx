import React, { useCallback, useEffect, useState } from 'react'
import { ResponsiveContainer, ComposedChart, CartesianGrid, XAxis, YAxis, Tooltip, Bar, Line, Legend } from 'recharts'
import useMarketStore from '../../../stores/marketStore'
import useAnalyticsStore from '../../../stores/analyticsStore'
import { fetchFuturesOi } from '../../../services/analyticsApi'
import { pollWhileVisible } from '../../../utils/pollWhileVisible'
import SignalBadge from '../SignalBadge'
import AnalyticsMetric from '../AnalyticsMetric'
import InsightBanner from '../InsightBanner'
import FullscreenPanel from '../FullscreenPanel'
import LoadingSkeleton from '../LoadingSkeleton'

const FUTURES_OI_SYMBOLS = ['NIFTY', 'BANKNIFTY']

// Standard OI-buildup 2x2 — mirrors the badge tone scheme used elsewhere in analytics.
const PATTERN_TONE = {
  LONG_BUILDUP: 'bullish',
  SHORT_COVERING: 'bullish',
  SHORT_BUILDUP: 'bearish',
  LONG_UNWINDING: 'bearish',
  NEUTRAL: 'neutral',
}

const HOURS_OPTIONS = [
  { label: '4h', value: 4 },
  { label: '8h', value: 8 },
  { label: '24h', value: 24 },
  { label: '72h', value: 72 },
]

export default function FuturesOiSection() {
  const globalSymbol = useMarketStore(s => s.symbol)
  const setError = useAnalyticsStore(s => s.setError)

  const [symbol, setSymbol] = useState(FUTURES_OI_SYMBOLS.includes(globalSymbol) ? globalSymbol : 'NIFTY')
  const [hours, setHours] = useState(8)
  const [futuresOi, setFuturesOi] = useState(null)
  const [unsupported, setUnsupported] = useState(false)

  // Keep local symbol in sync with the global symbol when it's a tracked one;
  // otherwise fall back to NIFTY and surface a note instead of erroring.
  useEffect(() => {
    if (FUTURES_OI_SYMBOLS.includes(globalSymbol)) {
      setSymbol(globalSymbol)
      setUnsupported(false)
    } else {
      setUnsupported(true)
    }
  }, [globalSymbol])

  const refresh = useCallback(async () => {
    if (!FUTURES_OI_SYMBOLS.includes(symbol)) return
    try {
      const data = await fetchFuturesOi(symbol, hours)
      setFuturesOi(data)
      setError(null)
    } catch (e) {
      setError(e.message)
    }
  }, [symbol, hours, setError])

  useEffect(() => {
    refresh()
    // Backend only recomputes futures OI every 120s (fetch_futures_oi job) —
    // 20s polling gives headroom without 24x oversampling.
    const stop = pollWhileVisible(refresh, 20000)
    return stop
  }, [refresh])

  if (unsupported && !FUTURES_OI_SYMBOLS.includes(symbol)) {
    return (
      <div className="glass-panel panel panel--compact">
        <div style={{ fontSize: 'var(--type-micro)', color: 'var(--text-muted)', letterSpacing: '0.08em', textTransform: 'uppercase', marginBottom: '0.6rem' }}>
          Futures OI
        </div>
        <div style={{ color: '#94A3B8', fontSize: 'var(--type-sm)', padding: '1rem 0' }}>
          Futures OI is only tracked for NIFTY and BANKNIFTY — switch the global symbol, or use the toggle below to browse either one independently.
        </div>
        <SymbolToggle symbol={symbol} setSymbol={setSymbol} />
      </div>
    )
  }

  if (!futuresOi) return <LoadingSkeleton label={`Futures OI — ${symbol}`} />

  const chartData = (futuresOi.series || []).map(p => ({
    time: p.time?.slice(11, 16) ?? p.time,
    oi: p.oi,
    price: p.price,
    pattern: p.pattern,
  }))

  const shift = futuresOi.oi_shift

  const patternInsight = futuresOi.current_pattern && futuresOi.current_pattern !== 'NEUTRAL'
    ? {
        text: `Current OI/price action shows ${futuresOi.current_pattern.replace(/_/g, ' ').toLowerCase()}${futuresOi.oi_change_pct != null ? ` (OI ${futuresOi.oi_change_pct >= 0 ? '+' : ''}${futuresOi.oi_change_pct}%)` : ''} — ${PATTERN_TONE[futuresOi.current_pattern] === 'bullish' ? 'typically a bullish continuation signal' : PATTERN_TONE[futuresOi.current_pattern] === 'bearish' ? 'typically a bearish continuation signal' : 'a neutral positioning signal'}.`,
        tone: PATTERN_TONE[futuresOi.current_pattern] || 'neutral',
      }
    : null

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '0.6rem' }}>
      <div className="glass-panel panel panel--compact">
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.6rem', flexWrap: 'wrap', gap: '0.5rem' }}>
          <div style={{ fontSize: 'var(--type-micro)', color: 'var(--text-muted)', letterSpacing: '0.08em', textTransform: 'uppercase' }}>
            Futures OI — {futuresOi.symbol || symbol}
          </div>
          <SignalBadge text={futuresOi.current_pattern || '--'} tone={PATTERN_TONE[futuresOi.current_pattern] || 'neutral'} />
        </div>

        <SymbolToggle symbol={symbol} setSymbol={setSymbol} />

        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(110px, 1fr))', gap: '0.75rem', marginTop: '0.75rem' }}>
          <AnalyticsMetric label="Current OI" value={futuresOi.current_oi != null ? futuresOi.current_oi.toLocaleString() : '--'} hero />
          <AnalyticsMetric label="Current Price" value={futuresOi.current_price ?? '--'} />
          <AnalyticsMetric
            label="OI Change %"
            value={futuresOi.oi_change_pct != null ? `${futuresOi.oi_change_pct}%` : '--'}
            color={futuresOi.oi_change_pct >= 0 ? 'var(--signal-bullish)' : 'var(--signal-bearish)'}
          />
        </div>

        <div style={{ display: 'flex', gap: '0.4rem', marginTop: '0.75rem' }}>
          {HOURS_OPTIONS.map(opt => (
            <button key={opt.value} onClick={() => setHours(opt.value)} style={{
              fontSize: 'var(--type-label)', padding: '0.3rem 0.6rem', borderRadius: '6px', cursor: 'pointer',
              fontFamily: 'var(--font-mono)',
              background: hours === opt.value ? 'rgba(201,180,115,0.15)' : 'rgba(255,255,255,0.03)',
              border: `1px solid ${hours === opt.value ? 'rgba(201,180,115,0.4)' : 'var(--color-border)'}`,
              color: hours === opt.value ? 'var(--color-warning)' : '#94A3B8',
            }}>
              {opt.label}
            </button>
          ))}
        </div>
      </div>

      {patternInsight && <InsightBanner text={patternInsight.text} tone={patternInsight.tone} icon="📉" />}

      {shift && shift.shift_detected && (
        <div style={{
          padding: '0.6rem 0.75rem', borderRadius: '8px',
          background: shift.direction === 'UP' ? 'rgba(92,214,138,0.1)' : 'rgba(232,145,145,0.1)',
          border: `1px solid ${shift.direction === 'UP' ? 'rgba(92,214,138,0.3)' : 'rgba(232,145,145,0.3)'}`,
          color: shift.direction === 'UP' ? 'var(--signal-bullish)' : 'var(--signal-bearish)',
          fontSize: 'var(--type-label)', fontFamily: 'var(--font-mono)',
        }}>
          OI Shift Detected — {shift.direction} {shift.pct_change}% ({shift.from_oi?.toLocaleString()} → {shift.to_oi?.toLocaleString()})
        </div>
      )}

      <FullscreenPanel title={`OI vs Price — Last ${hours}h`}>
        {chartData.length > 0 ? (
          <ResponsiveContainer width="100%" height={280}>
            <ComposedChart data={chartData}>
              <CartesianGrid strokeDasharray="3 3" stroke="rgba(255,255,255,0.05)" />
              <XAxis dataKey="time" tick={{ fontSize: 11, fill: '#8A9CB5' }} />
              {/* Both series sit on a large non-zero baseline (OI ~16M,
                  price ~24000) with small relative swings -- without an
                  explicit domain, Recharts defaults to including 0, which
                  squashes real movement into what looks like a flat line
                  pinned near the top of the axis. Same fix pattern already
                  used by IVAnalyticsSection/IntradayChartsSection. */}
              <YAxis yAxisId="oi" domain={['auto', 'auto']} tick={{ fontSize: 11, fill: '#8A9CB5' }} tickFormatter={v => v >= 1e7 ? `${(v / 1e7).toFixed(2)}Cr` : v >= 1e5 ? `${(v / 1e5).toFixed(1)}L` : v} />
              <YAxis yAxisId="price" orientation="right" domain={['auto', 'auto']} tick={{ fontSize: 11, fill: '#94A3B8' }} />
              <Tooltip contentStyle={{ background: 'var(--color-bg-primary)', border: '1px solid rgba(255,255,255,0.08)', fontSize: 'var(--type-label)' }} />
              <Legend wrapperStyle={{ fontSize: 'var(--type-label)' }} />
              <Bar yAxisId="oi" dataKey="oi" name="OI" fill="rgba(79,209,197,0.4)" radius={[2, 2, 0, 0]} />
              <Line yAxisId="price" dataKey="price" name="Price" stroke="#C9B473" strokeWidth={2} dot={false} />
            </ComposedChart>
          </ResponsiveContainer>
        ) : (
          <div style={{ color: 'var(--text-muted)', fontSize: 'var(--type-label)', textAlign: 'center', padding: '2rem' }}>
            No OI history yet for this window — accumulates through the trading session.
          </div>
        )}
      </FullscreenPanel>
    </div>
  )
}

function SymbolToggle({ symbol, setSymbol }) {
  return (
    <div style={{ display: 'flex', gap: '0.4rem' }}>
      {FUTURES_OI_SYMBOLS.map(s => (
        <button key={s} onClick={() => setSymbol(s)} style={{
          fontSize: 'var(--type-label)', padding: '0.3rem 0.6rem', borderRadius: '6px', cursor: 'pointer',
          fontFamily: 'var(--font-mono)',
          background: symbol === s ? 'rgba(74,127,179,0.15)' : 'rgba(255,255,255,0.03)',
          border: `1px solid ${symbol === s ? 'rgba(74,127,179,0.4)' : 'var(--color-border)'}`,
          color: symbol === s ? 'var(--color-accent-blue)' : '#94A3B8',
        }}>
          {s}
        </button>
      ))}
    </div>
  )
}
