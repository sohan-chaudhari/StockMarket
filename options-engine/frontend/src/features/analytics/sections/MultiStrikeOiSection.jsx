import React, { useCallback, useEffect, useMemo, useState } from 'react'
import { ResponsiveContainer, ComposedChart, BarChart, CartesianGrid, XAxis, YAxis, Tooltip, Line, Bar, Legend, Cell } from 'recharts'
import useMarketStore from '../../../stores/marketStore'
import useAnalyticsStore from '../../../stores/analyticsStore'
import { pollWhileVisible } from '../../../utils/pollWhileVisible'
import { fetchOiHeatmap, fetchMultiStrikeOi } from '../../../services/analyticsApi'
import LoadingSkeleton from '../LoadingSkeleton'
import InsightBanner from '../InsightBanner'

const LINE_COLORS = ['#4FD1C5', '#DD6B20', '#D69E2E', '#A78BFA', '#F472B6', '#7BA8D0']

export default function MultiStrikeOiSection() {
  const symbol = useMarketStore(s => s.symbol)
  const multiOi = useAnalyticsStore(s => s.multiStrikeOi)
  const setMultiStrikeOi = useAnalyticsStore(s => s.setMultiStrikeOi)
  const setError = useAnalyticsStore(s => s.setError)

  const [availableStrikes, setAvailableStrikes] = useState([])
  const [selected, setSelected] = useState([])
  const [optionType, setOptionType] = useState('CE')
  const [scrubIndex, setScrubIndex] = useState(0)

  // Reset selection on symbol change — a strike selected under one symbol
  // has no meaning for another (same fix pattern as ChainAnalyticsSection's
  // expiry reset: "a cached expiry from one symbol has no meaning for
  // another"). Without this, switching NIFTY -> BANKNIFTY kept querying
  // NIFTY strike numbers against BANKNIFTY's history and silently returned
  // empty series.
  useEffect(() => {
    setSelected([])
    setAvailableStrikes([])
  }, [symbol])

  // Seed strike choices from the live chain (nearest-to-spot 10 strikes)
  useEffect(() => {
    fetchOiHeatmap(symbol).then(data => {
      const strikes = (data.strikes || [])
        .map(s => s.strike)
        .sort((a, b) => Math.abs(a - data.spot) - Math.abs(b - data.spot))
        .slice(0, 10)
        .sort((a, b) => a - b)
      setAvailableStrikes(strikes)
      setSelected(prev => (prev.length ? prev : strikes.slice(0, 3)))
    }).catch(() => {})
  }, [symbol])

  const refresh = useCallback(async () => {
    if (selected.length === 0) return
    try {
      const data = await fetchMultiStrikeOi(symbol, selected, optionType)
      setMultiStrikeOi(data)
      setError(null)
    } catch (e) {
      setError(e.message)
    }
  }, [symbol, selected, optionType, setMultiStrikeOi, setError])

  useEffect(() => {
    refresh()
    const stop = pollWhileVisible(refresh, 15000)
    return stop
  }, [refresh])

  const toggleStrike = (s) => {
    setSelected(prev => prev.includes(s) ? prev.filter(x => x !== s) : prev.length < 6 ? [...prev, s] : prev)
  }

  // Merge per-strike series into one timeline for a multi-line chart
  const merged = {}
  if (multiOi) {
    for (const [key, points] of Object.entries(multiOi.series || {})) {
      for (const p of points) {
        const t = p.time.slice(11, 16)
        if (!merged[t]) merged[t] = { time: t }
        merged[t][key] = p.oi
      }
    }
  }
  const chartData = Object.values(merged).sort((a, b) => a.time.localeCompare(b.time))
  const seriesKeys = multiOi ? Object.keys(multiOi.series || {}) : []

  // Sorted unique timestamps (full ISO, not truncated) across every series —
  // drives the scrubber's index range for the historical replay feature.
  const timeline = useMemo(() => {
    if (!multiOi) return []
    const times = new Set()
    for (const points of Object.values(multiOi.series || {})) {
      for (const p of points) times.add(p.time)
    }
    return [...times].sort()
  }, [multiOi])

  // Keep the scrubber pinned to the latest point as new data polls in (if the
  // user was already at/near the end), otherwise just clamp so it stays valid.
  useEffect(() => {
    setScrubIndex(prev => {
      if (timeline.length === 0) return 0
      const lastMax = timeline.length - 1
      if (prev >= lastMax - 1) return lastMax
      return Math.min(prev, lastMax)
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [timeline.length])

  const scrubTime = timeline[scrubIndex] ?? null

  // Snapshot of every selected series' OI at (or nearest before) the scrubbed
  // timestamp — different strikes' snapshot times don't always align exactly,
  // so pick the closest point at or before scrubTime per series.
  const snapshot = useMemo(() => {
    if (!multiOi || !scrubTime) return []
    return seriesKeys.map((key, i) => {
      const points = multiOi.series[key] || []
      let best = null
      for (const p of points) {
        if (p.time <= scrubTime) {
          if (!best || p.time > best.time) best = p
        }
      }
      return {
        key,
        oi: best ? best.oi : null,
        oiChange: best ? best.oi_change : null,
        ltp: best ? best.ltp : null,
        atTime: best ? best.time : null,
        color: LINE_COLORS[i % LINE_COLORS.length],
      }
    })
  }, [multiOi, seriesKeys, scrubTime])

  // "At a glance" read for the scrubbed snapshot — which selected strike carries
  // the most OI right now. Tone stays neutral: an OI-change sign alone doesn't
  // reliably signal bullish/bearish without price context, so this states the
  // fact without a directional claim.
  const oiInsight = (() => {
    if (snapshot.length === 0) return null
    const withOi = snapshot.filter(s => s.oi != null)
    if (withOi.length === 0) return null
    const top = withOi.reduce((a, b) => (b.oi > a.oi ? b : a))
    return {
      text: `Strike ${top.key} carries the highest ${optionType} OI in this snapshot at ${top.oi.toLocaleString()}${top.oiChange != null ? ` (${top.oiChange >= 0 ? '+' : ''}${top.oiChange.toLocaleString()} change)` : ''}.`,
      tone: 'neutral',
    }
  })()

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '0.6rem' }}>
      <div className="glass-panel panel panel--compact">
        <div style={{ fontSize: 'var(--type-micro)', color: 'var(--text-muted)', letterSpacing: '0.08em', textTransform: 'uppercase', marginBottom: '0.6rem' , minHeight: 32 }}>
          Multi-Strike OI — {symbol} (select up to 6 strikes)
        </div>
        <div style={{ display: 'flex', gap: '0.4rem', flexWrap: 'wrap', marginBottom: '0.6rem' }}>
          {availableStrikes.map(s => (
            <button key={s} onClick={() => toggleStrike(s)} style={{
              fontSize: 'var(--type-label)', padding: '0.3rem 0.55rem', borderRadius: '6px', cursor: 'pointer',
              fontFamily: 'var(--font-mono)',
              background: selected.includes(s) ? 'rgba(74,127,179,0.15)' : 'rgba(255,255,255,0.03)',
              border: `1px solid ${selected.includes(s) ? 'rgba(74,127,179,0.4)' : 'var(--color-border)'}`,
              color: selected.includes(s) ? 'var(--color-accent-blue)' : '#94A3B8',
            }}>
              {s}
            </button>
          ))}
        </div>
        <div style={{ display: 'flex', gap: '0.4rem' }}>
          {['CE', 'PE'].map(t => (
            <button key={t} onClick={() => setOptionType(t)} style={{
              fontSize: 'var(--type-label)', padding: '0.3rem 0.6rem', borderRadius: '6px', cursor: 'pointer',
              background: optionType === t ? 'rgba(201,180,115,0.15)' : 'rgba(255,255,255,0.03)',
              border: `1px solid ${optionType === t ? 'rgba(201,180,115,0.4)' : 'var(--color-border)'}`,
              color: optionType === t ? 'var(--color-warning)' : '#94A3B8',
            }}>
              {t}
            </button>
          ))}
        </div>
      </div>

      {!multiOi ? <LoadingSkeleton /> : (
        <div className="glass-panel panel panel--compact">
          <div style={{ fontSize: 'var(--type-micro)', color: 'var(--text-muted)', letterSpacing: '0.08em', textTransform: 'uppercase', marginBottom: '0.6rem' , minHeight: 32 }}>
            OI History — Selected Strikes ({optionType})
          </div>
          {chartData.length > 1 ? (
            <ResponsiveContainer width="100%" height={280}>
              <ComposedChart data={chartData}>
                <CartesianGrid strokeDasharray="3 3" stroke="rgba(255,255,255,0.05)" />
                <XAxis dataKey="time" tick={{ fontSize: 11, fill: '#8A9CB5' }} />
                {/* OI sits on a large non-zero baseline with small relative
                    swings -- without an explicit domain, Recharts defaults
                    to including 0 and the real movement reads as a flat
                    line. Same fix already applied to FuturesOiSection. */}
                <YAxis domain={['auto', 'auto']} tick={{ fontSize: 11, fill: '#8A9CB5' }} tickFormatter={v => v >= 1e5 ? `${(v / 1e5).toFixed(1)}L` : v} />
                <Tooltip contentStyle={{ background: 'var(--color-bg-primary)', border: '1px solid rgba(255,255,255,0.08)', fontSize: 'var(--type-label)' }} />
                <Legend wrapperStyle={{ fontSize: 'var(--type-label)' }} />
                {seriesKeys.map((key, i) => (
                  <Line key={key} dataKey={key} name={key} stroke={LINE_COLORS[i % LINE_COLORS.length]} strokeWidth={2} dot={false} />
                ))}
              </ComposedChart>
            </ResponsiveContainer>
          ) : (
            <div style={{ color: 'var(--text-muted)', fontSize: 'var(--type-label)', textAlign: 'center', padding: '2rem' }}>
              Not enough history yet for the selected strikes — accumulates through the trading session.
            </div>
          )}
        </div>
      )}

      {multiOi && timeline.length > 0 && (
        <div className="glass-panel panel panel--compact">
          <div style={{ fontSize: 'var(--type-micro)', color: 'var(--text-muted)', letterSpacing: '0.08em', textTransform: 'uppercase', marginBottom: '0.6rem' , minHeight: 32 }}>
            Historical Replay — Scrub to a Point in Time
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem', marginBottom: '0.8rem' }}>
            <input
              type="range"
              min={0}
              max={Math.max(timeline.length - 1, 0)}
              step={1}
              value={scrubIndex}
              onChange={e => setScrubIndex(Number(e.target.value))}
              style={{ flex: 1, accentColor: 'var(--color-accent)', cursor: 'pointer' }}
              aria-label="Scrub through OI history"
            />
            <div style={{
              fontSize: 'var(--type-label)', fontFamily: 'var(--font-mono)', color: 'var(--color-warning)',
              minWidth: '11rem', textAlign: 'right', whiteSpace: 'nowrap',
            }}>
              {scrubTime ? scrubTime.slice(0, 19).replace('T', ' ') : '—'}
            </div>
          </div>

          {snapshot.length > 0 ? (
            <>
              {oiInsight && (
                <div style={{ marginBottom: '0.6rem' }}>
                  <InsightBanner text={oiInsight.text} tone={oiInsight.tone} icon="📌" />
                </div>
              )}
              <ResponsiveContainer width="100%" height={200}>
                <BarChart data={snapshot}>
                  <CartesianGrid strokeDasharray="3 3" stroke="rgba(255,255,255,0.05)" />
                  <XAxis dataKey="key" tick={{ fontSize: 11, fill: '#8A9CB5' }} />
                  <YAxis tick={{ fontSize: 11, fill: '#8A9CB5' }} tickFormatter={v => v >= 1e5 ? `${(v / 1e5).toFixed(1)}L` : v} />
                  <Tooltip
                    contentStyle={{ background: 'var(--color-bg-primary)', border: '1px solid rgba(255,255,255,0.08)', fontSize: 'var(--type-label)' }}
                    formatter={(value, name) => [value >= 1e5 ? `${(value / 1e5).toFixed(2)}L` : value, name]}
                  />
                  <Bar dataKey="oi" name="OI">
                    {snapshot.map(s => <Cell key={s.key} fill={s.color} />)}
                  </Bar>
                </BarChart>
              </ResponsiveContainer>

              <table style={{ width: '100%', borderCollapse: 'collapse', marginTop: '0.6rem', fontSize: 'var(--type-sm)', fontFamily: 'var(--font-mono)', fontVariantNumeric: 'tabular-nums' }}>
                <thead>
                  {/* TB-03: these header cells were <td>s, so the table had no header
                      semantics at all; and the type was 8.8-10.4px, under the 12px floor. */}
                  <tr style={{ color: 'var(--text-muted)', textTransform: 'uppercase', fontSize: 'var(--type-sm)' }}>
                    <th scope="col" style={{ padding: '0.4rem 0.5rem', textAlign: 'left', fontWeight: 600 }}>Strike</th>
                    <th scope="col" style={{ padding: '0.4rem 0.5rem', textAlign: 'right', fontWeight: 600 }}>OI</th>
                    <th scope="col" style={{ padding: '0.4rem 0.5rem', textAlign: 'right', fontWeight: 600 }}>OI Change</th>
                    <th scope="col" style={{ padding: '0.4rem 0.5rem', textAlign: 'right', fontWeight: 600 }}>LTP</th>
                    <th scope="col" style={{ padding: '0.4rem 0.5rem', textAlign: 'right', fontWeight: 600 }}>As of</th>
                  </tr>
                </thead>
                <tbody>
                  {snapshot.map(s => (
                    <tr key={s.key} style={{ borderTop: '1px solid rgba(255,255,255,0.05)' }}>
                      <td style={{ padding: '0.4rem 0.5rem', color: s.color }}>{s.key}</td>
                      <td style={{ padding: '0.4rem 0.5rem', textAlign: 'right', color: 'var(--text-primary-alt)' }}>
                        {s.oi != null ? s.oi.toLocaleString() : '—'}
                      </td>
                      <td style={{
                        padding: '0.4rem 0.5rem', textAlign: 'right', whiteSpace: 'nowrap',
                        color: s.oiChange > 0 ? 'var(--signal-bullish)' : s.oiChange < 0 ? 'var(--signal-bearish)' : 'var(--text-secondary)',
                      }}>
                        {/* RS-05: the arrow carries direction without relying on colour. */}
                        {s.oiChange != null ? `${s.oiChange >= 0 ? '▲' : '▼'} ${s.oiChange.toLocaleString('en-IN')}` : '—'}
                      </td>
                      <td style={{ padding: '0.4rem 0.5rem', textAlign: 'right', color: 'var(--text-primary-alt)' }}>
                        {s.ltp != null ? s.ltp.toFixed(2) : '—'}
                      </td>
                      <td style={{ padding: '0.4rem 0.5rem', textAlign: 'right', color: 'var(--text-muted)', fontSize: 'var(--type-sm)' }}>
                        {s.atTime ? s.atTime.slice(11, 19) : '—'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </>
          ) : (
            <div style={{ color: 'var(--text-muted)', fontSize: 'var(--type-label)', textAlign: 'center', padding: '1rem' }}>
              No snapshot available at this point in the timeline.
            </div>
          )}
        </div>
      )}
    </div>
  )
}
