import React, { useCallback, useEffect, useState } from 'react'
import useMarketStore from '../../../stores/marketStore'
import useAnalyticsStore from '../../../stores/analyticsStore'
import { pollWhileVisible } from '../../../utils/pollWhileVisible'
import { fetchTechnicalSignals } from '../../../services/analyticsApi'
import AnalyticsMetric from '../AnalyticsMetric'
import SignalBadge from '../SignalBadge'
import InsightBanner from '../InsightBanner'
import LoadingSkeleton from '../LoadingSkeleton'
import { MetricGrid } from '../../../components/ui/Metric'

const labelStyle = {
  fontSize: 'var(--type-micro)', color: 'var(--text-muted)', letterSpacing: '0.08em',
  textTransform: 'uppercase', marginBottom: '0.6rem',
}

const BIAS_TONE = { BULLISH: 'bullish', BEARISH: 'bearish', NEUTRAL: 'neutral' }

const PATTERN_LABELS = {
  DOJI: 'Doji',
  HAMMER: 'Hammer',
  SHOOTING_STAR: 'Shooting Star',
  BULLISH_ENGULFING: 'Bullish Engulfing',
  BEARISH_ENGULFING: 'Bearish Engulfing',
  MORNING_STAR: 'Morning Star',
  EVENING_STAR: 'Evening Star',
}

function fmtTime(iso) {
  if (!iso) return '—'
  try {
    const d = new Date(iso)
    return d.toLocaleString('en-IN', {
      day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit',
    })
  } catch {
    return iso
  }
}

function fmtPrice(v) {
  return v === null || v === undefined ? '—' : v.toLocaleString('en-IN', { maximumFractionDigits: 2 })
}

function PatternRow({ p }) {
  const tone = BIAS_TONE[p.bias] || 'neutral'
  const pct = Math.round((p.strength || 0) * 100)
  const color = tone === 'bullish' ? 'var(--signal-bullish)' : tone === 'bearish' ? 'var(--signal-bearish)' : '#94A3B8'
  return (
    <div style={{
      display: 'flex', alignItems: 'center', gap: '0.75rem', padding: '0.5rem 0.6rem',
      borderRadius: '6px', background: 'rgba(255,255,255,0.02)',
    }}>
      <div style={{ minWidth: '150px', fontSize: 'var(--type-label)', color: '#E2E8F0', fontWeight: 600 }}>
        {PATTERN_LABELS[p.pattern] || p.pattern}
      </div>
      <SignalBadge text={p.bias} tone={tone} />
      <div style={{ flex: 1, minWidth: '80px', display: 'flex', alignItems: 'center', gap: '0.4rem' }}>
        <div style={{ flex: 1, height: '5px', borderRadius: '3px', background: 'rgba(255,255,255,0.08)', overflow: 'hidden' }}>
          <div style={{ width: `${pct}%`, height: '100%', background: color, borderRadius: '3px' }} />
        </div>
        <span style={{ fontFamily: 'var(--font-mono)', fontSize: 'var(--type-label)', color, minWidth: '32px', textAlign: 'right' }}>
          {pct}%
        </span>
      </div>
      <div style={{ fontFamily: 'var(--font-mono)', fontSize: 'var(--type-micro)', color: 'var(--text-muted)', minWidth: '120px', textAlign: 'right' }}>
        {fmtTime(p.time)}
      </div>
    </div>
  )
}

function CrossoverRow({ c }) {
  const isGolden = c.type === 'GOLDEN_CROSS'
  const tone = isGolden ? 'bullish' : 'bearish'
  const color = isGolden ? 'var(--signal-bullish)' : 'var(--signal-bearish)'
  return (
    <div style={{
      display: 'flex', alignItems: 'center', gap: '0.75rem', padding: '0.5rem 0.6rem',
      borderRadius: '6px', background: 'rgba(255,255,255,0.02)',
    }}>
      <div style={{ minWidth: '150px' }}>
        <SignalBadge text={c.type} tone={tone} />
      </div>
      <div style={{ flex: 1, display: 'flex', gap: '1rem', fontFamily: 'var(--font-mono)', fontSize: 'var(--type-label)' }}>
        <span style={{ color: '#94A3B8' }}>Short MA <span style={{ color: '#E2E8F0' }}>{fmtPrice(c.short_ma)}</span></span>
        <span style={{ color: '#94A3B8' }}>Long MA <span style={{ color: '#E2E8F0' }}>{fmtPrice(c.long_ma)}</span></span>
      </div>
      <div style={{ fontFamily: 'var(--font-mono)', fontSize: 'var(--type-micro)', color: 'var(--text-muted)', minWidth: '120px', textAlign: 'right' }}>
        {fmtTime(c.time)}
      </div>
      <span style={{ color, fontSize: 'var(--type-body)' }}>{isGolden ? '▲' : '▼'}</span>
    </div>
  )
}

export default function TechnicalSignalsSection() {
  const symbol = useMarketStore(s => s.symbol)
  const setError = useAnalyticsStore(s => s.setError)

  const [data, setData] = useState(null)
  const [unavailable, setUnavailable] = useState(false)

  const refresh = useCallback(async () => {
    try {
      const res = await fetchTechnicalSignals(symbol)
      setData(res)
      setUnavailable(false)
      setError(null)
    } catch (e) {
      if (/not available/i.test(e.message || '')) {
        setUnavailable(true)
        setData(null)
        setError(null)
      } else {
        setError(e.message)
      }
    }
  }, [symbol, setError])

  useEffect(() => {
    setData(null)
    setUnavailable(false)
    refresh()
    const stop = pollWhileVisible(refresh, 45000)
    return stop
  }, [refresh])

  if (unavailable) {
    return (
      <div className="glass-panel panel panel--spacious" style={{textAlign: 'center', color: 'var(--text-muted)', fontSize: 'var(--type-sm)'}}>
        Technical signals are not tracked for {symbol}.
      </div>
    )
  }

  if (!data) return <LoadingSkeleton label={`Technical Signals — ${symbol}`} />

  const patterns = data.latest_patterns || []
  const crossovers = data.latest_crossovers || []
  const biasTone = BIAS_TONE[data.overall_bias] || 'neutral'

  const latestPattern = patterns[0]
  const latestCrossover = crossovers[0]
  let signalsInsightText = `Overall bias is ${data.overall_bias} across ${data.candle_count} candles analyzed.`
  if (latestPattern) {
    signalsInsightText += ` Most recent pattern: ${PATTERN_LABELS[latestPattern.pattern] || latestPattern.pattern} (${Math.round((latestPattern.strength || 0) * 100)}% strength, ${fmtTime(latestPattern.time)}).`
  } else if (latestCrossover) {
    signalsInsightText += ` Most recent crossover: ${latestCrossover.type.replace(/_/g, ' ')} at ${fmtTime(latestCrossover.time)}.`
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '0.6rem' }}>
      <div className="glass-panel glass-panel--primary panel panel--compact">
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.75rem' }}>
          <div>
            <div style={{ fontSize: 'var(--type-body)', fontWeight: 700, color: '#E2E8F0' }}>{data.symbol}</div>
            <div style={{ fontSize: 'var(--type-micro)', color: 'var(--text-muted)', marginTop: '2px' }}>
              {data.candle_count} candles analyzed{data.timeframe ? ` · ${data.timeframe} bars` : ''}
            </div>
          </div>
          <SignalBadge text={data.overall_bias} tone={biasTone} />
        </div>
        <MetricGrid min={120}>
          <AnalyticsMetric label="Current Price" value={fmtPrice(data.last_close)} hero />
          <AnalyticsMetric label="MA 20" value={fmtPrice(data.ma_20)} />
          <AnalyticsMetric label="MA 50" value={fmtPrice(data.ma_50)} />
          <AnalyticsMetric label="MA 200" value={fmtPrice(data.ma_200)} />
        </MetricGrid>
      </div>

      <InsightBanner text={signalsInsightText} tone={biasTone} icon="🕯️" />

      <div className="glass-panel panel panel--compact">
        <div style={labelStyle}>Latest Patterns</div>
        <div style={{ display: 'flex', flexDirection: 'column', gap: '0.3rem' }}>
          {patterns.map((p, i) => <PatternRow key={`${p.time}-${i}`} p={p} />)}
          {patterns.length === 0 && (
            <div style={{ color: 'var(--text-muted)', fontSize: 'var(--type-label)', textAlign: 'center', padding: '1rem' }}>
              No recent candlestick patterns detected.
            </div>
          )}
        </div>
      </div>

      <div className="glass-panel panel panel--compact">
        <div style={labelStyle}>Latest Crossovers</div>
        <div style={{ display: 'flex', flexDirection: 'column', gap: '0.3rem' }}>
          {crossovers.map((c, i) => <CrossoverRow key={`${c.time}-${i}`} c={c} />)}
          {crossovers.length === 0 && (
            <div style={{ color: 'var(--text-muted)', fontSize: 'var(--type-label)', textAlign: 'center', padding: '1rem' }}>
              No recent MA crossovers detected.
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
