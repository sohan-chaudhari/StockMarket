import React, { useCallback, useEffect } from 'react'
import useMarketStore from '../../../stores/marketStore'
import useAnalyticsStore from '../../../stores/analyticsStore'
import { pollWhileVisible } from '../../../utils/pollWhileVisible'
import { fetchLiquidity } from '../../../services/analyticsApi'
import AnalyticsMetric from '../AnalyticsMetric'
import LoadingSkeleton from '../LoadingSkeleton'
import InsightBanner from '../InsightBanner'

const TIER_COLOR = { HIGH: '#4FD1C5', MEDIUM: '#D69E2E', LOW: '#DD6B20' }
const SIDE_COLOR = { CE: 'var(--instrument-call)', PE: 'var(--instrument-put)' }

function buildInsight(avgSpread, highPct, best) {
  if (avgSpread == null && highPct == null) return null

  const spreadPct = avgSpread != null ? avgSpread * 100 : null
  const thin = (spreadPct != null && spreadPct > 2) || (highPct != null && highPct < 30)

  const parts = []
  if (spreadPct != null) parts.push(`average spread is ${spreadPct.toFixed(2)}%`)
  if (highPct != null) parts.push(`${highPct.toFixed(0)}% of contracts are HIGH-tier liquidity`)

  let text = parts.length ? `Overall, ${parts.join(' and ')}.` : ''
  if (best) {
    text += ` For a large or time-sensitive order, ${best.strike} ${best.option_type} is the most liquid contract on the chain right now.`
  }

  if (thin) {
    text += ' Liquidity is thin — expect wider slippage and partial fills on aggressive orders.'
    return { tone: 'warn', text: text.trim() }
  }

  return { tone: 'neutral', text: text.trim() }
}

export default function LiquiditySection() {
  const symbol = useMarketStore(s => s.symbol)
  const liquidity = useAnalyticsStore(s => s.liquidity)
  const setLiquidity = useAnalyticsStore(s => s.setLiquidity)
  const setError = useAnalyticsStore(s => s.setError)

  const refresh = useCallback(async () => {
    try {
      const data = await fetchLiquidity(symbol)
      setLiquidity(data)
      setError(null)
    } catch (e) {
      setError(e.message)
    }
  }, [symbol, setLiquidity, setError])

  useEffect(() => {
    refresh()
    // Backend only recomputes underlying chain data every ~120s
    // (fetch_historical_all job) — 20s polling gives headroom without 24x
    // oversampling.
    const stop = pollWhileVisible(refresh, 20000)
    return stop
  }, [refresh])

  if (!liquidity) return <LoadingSkeleton label={`Liquidity Map — ${symbol}`} />

  const all = liquidity.strikes || []
  const strikes = all.slice(0, 30)

  const withSpread = all.filter(s => s.spread_pct != null)
  const avgSpread = withSpread.length ? withSpread.reduce((a, s) => a + s.spread_pct, 0) / withSpread.length : null
  const highPct = all.length ? (all.filter(s => s.liquidity_tier === 'HIGH').length / all.length) * 100 : null
  const best = all.length ? all.reduce((a, b) => (b.liquidity_score > a.liquidity_score ? b : a)) : null

  const insight = buildInsight(avgSpread, highPct, best)

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '0.6rem' }}>
      <div className="glass-panel panel panel--compact">
        <div style={{ fontSize: 'var(--type-micro)', color: 'var(--text-muted)', letterSpacing: '0.08em', textTransform: 'uppercase', marginBottom: '0.6rem' }}>
          Liquidity Summary
        </div>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(120px, 1fr))', gap: '0.75rem' }}>
          <AnalyticsMetric label="Avg Spread" value={avgSpread != null ? `${(avgSpread * 100).toFixed(2)}%` : '--'} />
          <AnalyticsMetric label="High-Tier Strikes" value={highPct != null ? `${highPct.toFixed(0)}%` : '--'} color="var(--color-accent-blue)" />
          <AnalyticsMetric label="Most Liquid" value={best ? `${best.strike} ${best.option_type}` : '--'} color="var(--color-accent-blue)" hero />
          <AnalyticsMetric label="Contracts Scored" value={all.length || '--'} />
        </div>
      </div>

      {insight && <InsightBanner text={insight.text} tone={insight.tone} />}

      <div className="glass-panel panel panel--compact">
      <div style={{ fontSize: 'var(--type-micro)', color: 'var(--text-muted)', letterSpacing: '0.08em', textTransform: 'uppercase', marginBottom: '0.6rem' }}>
        Liquidity Map (nearest 30 strikes to spot) — hover a tile for bid/ask/spread
      </div>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(90px, 1fr))', gap: '0.4rem' }}>
        {strikes.map((s, i) => {
          const sideColor = SIDE_COLOR[s.option_type] || '#94A3B8'
          const tierColor = TIER_COLOR[s.liquidity_tier] || 'var(--text-muted)'
          const title = s.bid != null && s.ask != null
            ? `Bid ${s.bid} / Ask ${s.ask} — spread ${s.spread_pct != null ? (s.spread_pct * 100).toFixed(2) : '--'}%`
            : undefined
          return (
            <div key={`${s.strike}-${s.option_type}-${i}`} title={title} style={{
              padding: '0.4rem', borderRadius: '6px',
              background: `${tierColor}22`,
              border: `1px solid ${tierColor}55`,
              borderLeft: `3px solid ${sideColor}`,
            }}>
              <div style={{ fontFamily: 'var(--font-mono)', fontSize: 'var(--type-label)', color: '#E2E8F0', fontWeight: 600 }}>
                {s.strike} <span style={{ color: sideColor }}>{s.option_type}</span>
              </div>
              <div style={{ fontSize: 'var(--type-label)', color: TIER_COLOR[s.liquidity_tier] || '#94A3B8' }}>
                {s.liquidity_score?.toFixed(0)} · {s.liquidity_tier}
              </div>
              {s.spread_pct != null && (
                <div style={{ fontSize: 'var(--type-micro)', color: 'var(--text-muted)' }}>
                  spread {(s.spread_pct * 100).toFixed(2)}%
                </div>
              )}
            </div>
          )
        })}
        </div>
      </div>
    </div>
  )
}
