import React, { useCallback, useEffect, useRef, useState } from 'react'
import { ResponsiveContainer, ComposedChart, CartesianGrid, XAxis, YAxis, Tooltip, Line, Legend } from 'recharts'
import useMarketStore from '../../../stores/marketStore'
import useAnalyticsStore from '../../../stores/analyticsStore'
import { pollWhileVisible } from '../../../utils/pollWhileVisible'
import { fetchOiHeatmap, fetchMultiStraddle, fetchMultiStrikeOi } from '../../../services/analyticsApi'
import LoadingSkeleton from '../LoadingSkeleton'
import InsightBanner from '../InsightBanner'
import FullscreenPanel from '../FullscreenPanel'

const LINE_COLORS = ['#4FD1C5', '#DD6B20', '#D69E2E', '#A78BFA', '#F472B6', '#7BA8D0']
const MAX_COMBOS = 6

// This chart merges combo-premium series (from strike_oi_history) with the
// Call/Put OI overlay (also strike_oi_history) onto one shared HH:MM
// timeline. A THIRD source — futures_oi_history's own price series — was
// tried here as an "underlying price" overlay, but was removed after
// checking the live DB: futures_oi_history.price has tracked ~244 all
// session (e.g. 244.80 at 15:28 IST) while NIFTY's real level that same
// moment is ~24,480 per strike_oi_history's own strikes — the futures
// price-polling job is capturing the wrong instrument's LTP (magnitude
// matches an option premium, not the underlying), a pre-existing backend
// bug that also affects FuturesOiSection's own "Current Price" metric.
// Showing it, even correctly time-aligned, would just be a confidently-
// wrong number. Do not re-add a futures/spot price overlay to this file
// until that's fixed at the source.
//
// The two sources that remain here (combo premiums and OI) do NOT share a
// timestamp convention with what futures_oi_history used to send: this
// backend serializes strike_oi_history rows as `str(computed_at)` on a
// tz-aware datetime — the DB session runs in Asia/Calcutta (confirmed
// live), so the string keeps its "+05:30" suffix and reads as real IST
// wall-clock. That part of the original bug (a naive `.slice(11, 16)`
// misreading two different timestamp conventions as the same thing) is
// moot now that futures_oi_history is out of this file, but these helpers
// are kept since strike_oi_history's own two consumers (premiums and OI)
// still benefit from parsing real Date objects rather than raw string
// slicing.
function parseBackendTime(raw) {
  if (raw == null) return null
  const s = String(raw).replace(' ', 'T')
  // Explicit offset or 'Z' suffix -> already unambiguous.
  if (/[zZ]$|[+-]\d{2}:?\d{2}$/.test(s)) return new Date(s)
  // No offset -> treat as UTC rather than letting the browser's own
  // timezone silently apply an independent shift (strike_oi_history's own
  // serialization always carries an explicit "+05:30" today, so this
  // branch is defensive rather than on the active path right now).
  return new Date(s + 'Z')
}

// 2026-07-15: history depth was hardcoded to the backend's 8h default (today
// only) -- the backend already supports up to 720h/30 days on this same
// endpoint (strike_oi_history has no pruning job). Once the window can span
// multiple days, a bare HH:MM merge key collides across days (10:30 on two
// different dates would silently overwrite each other in `merged`), so the
// label needs the date prefixed whenever the selected window exceeds a
// single trading day.
function toIstLabel(date, includeDate) {
  if (!date || Number.isNaN(date.getTime())) return null
  const time = date.toLocaleTimeString('en-GB', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit', hour12: false })
  if (!includeDate) return time
  const day = date.toLocaleDateString('en-GB', { timeZone: 'Asia/Kolkata', day: '2-digit', month: '2-digit' })
  return `${day} ${time}`
}

const HISTORY_OPTIONS = [
  { label: 'Today', value: 8 },
  { label: '1D', value: 24 },
  { label: '3D', value: 72 },
  { label: '7D', value: 168 },
  { label: '30D', value: 720 },
]

export default function MultiStraddleSection() {
  const symbol = useMarketStore(s => s.symbol)
  const setError = useAnalyticsStore(s => s.setError)

  const [availableStrikes, setAvailableStrikes] = useState([])
  const [spot, setSpot] = useState(null)
  const [ceStrike, setCeStrike] = useState(null)
  const [peStrike, setPeStrike] = useState(null)
  const [combos, setCombos] = useState([])
  const [data, setData] = useState(null)
  const [showAvgPrice, setShowAvgPrice] = useState(false)
  const [showOiOverlay, setShowOiOverlay] = useState(false)
  const [oiData, setOiData] = useState(null)
  const [hours, setHours] = useState(8)
  const includeDate = hours > 24

  // Seed strike choices from the live chain (nearest-to-spot 10 strikes)
  useEffect(() => {
    fetchOiHeatmap(symbol).then(res => {
      const strikes = (res.strikes || [])
        .map(s => s.strike)
        .sort((a, b) => Math.abs(a - res.spot) - Math.abs(b - res.spot))
        .slice(0, 10)
        .sort((a, b) => a - b)
      setAvailableStrikes(strikes)
      setSpot(res.spot)
      if (strikes.length) {
        const atm = strikes.reduce((best, s) =>
          Math.abs(s - res.spot) < Math.abs(best - res.spot) ? s : best, strikes[0])
        setCeStrike(prev => prev ?? atm)
        setPeStrike(prev => prev ?? atm)
      }
    }).catch(() => {})
  }, [symbol])

  const atmAddedRef = useRef(false)
  useEffect(() => {
    if (spot == null || availableStrikes.length === 0 || atmAddedRef.current) return
    atmAddedRef.current = true
    addAtmStraddle()
  }, [spot, availableStrikes])

  const addCombo = () => {
    if (ceStrike == null || peStrike == null) return
    if (combos.length >= MAX_COMBOS) return
    const spec = `${ceStrike}:${peStrike}`
    setCombos(prev => prev.includes(spec) ? prev : [...prev, spec])
  }

  const addAtmStraddle = () => {
    if (spot == null || availableStrikes.length === 0) return
    if (combos.length >= MAX_COMBOS) return
    const atm = availableStrikes.reduce((best, s) =>
      Math.abs(s - spot) < Math.abs(best - spot) ? s : best, availableStrikes[0])
    const spec = `${atm}:${atm}`
    setCombos(prev => prev.includes(spec) ? prev : [...prev, spec])
  }

  const removeCombo = (spec) => {
    setCombos(prev => prev.filter(c => c !== spec))
  }

  // Strikes involved across all current combos — used to fetch the OI overlay
  const comboStrikes = [...new Set(combos.flatMap(spec => spec.split(':').map(Number)))].sort((a, b) => a - b)

  const refresh = useCallback(async () => {
    if (combos.length === 0) return
    try {
      const res = await fetchMultiStraddle(symbol, combos, hours)
      setData(res)
      setError(null)
    } catch (e) {
      setError(e.message)
    }
  }, [symbol, combos, hours, setError])

  const refreshOi = useCallback(async () => {
    if (!showOiOverlay || comboStrikes.length === 0) return
    try {
      // option_type omitted so both CE and PE history come back for each strike
      const res = await fetchMultiStrikeOi(symbol, comboStrikes, undefined, hours)
      setOiData(res)
    } catch (e) {
      setError(e.message)
    }
    // comboStrikes is derived fresh each render from `combos`; join it so the
    // effect below only re-fires when the actual strike set changes
  }, [symbol, showOiOverlay, comboStrikes.join(','), hours, setError]) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (combos.length === 0) {
      setData(null)
      return
    }
    refresh()
    const stop = pollWhileVisible(refresh, 15000)
    return stop
  }, [refresh, combos.length])

  useEffect(() => {
    if (!showOiOverlay || comboStrikes.length === 0) {
      setOiData(null)
      return
    }
    refreshOi()
    const stop = pollWhileVisible(refreshOi, 15000)
    return stop
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [refreshOi, showOiOverlay, comboStrikes.join(',')])

  // Merge per-combo series into one timeline for a multi-line chart. Keyed
  // by the whole IST minute as a NUMBER (epoch ms floored to :00), not the
  // formatted display label -- a bare HH:MM label collides across days once
  // the window exceeds 24h (10:30 on two different dates would silently
  // overwrite each other), and a formatted "DD/MM HH:MM" string can't be
  // reliably sorted with localeCompare across a month/year boundary either
  // (same class of bug as the expiry-date lexicographic sort fixed
  // elsewhere this session). A numeric minute bucket sidesteps both.
  function minuteBucket(date) {
    if (!date || Number.isNaN(date.getTime())) return null
    return Math.floor(date.getTime() / 60000)
  }

  const merged = {}
  const getBucket = (raw) => {
    const date = parseBackendTime(raw)
    const bucket = minuteBucket(date)
    if (bucket == null) return null
    if (!merged[bucket]) merged[bucket] = { _ts: bucket * 60000, time: toIstLabel(date, includeDate) }
    return merged[bucket]
  }

  if (data) {
    for (const [key, points] of Object.entries(data.series || {})) {
      for (const p of points) {
        const row = getBucket(p.time)
        if (row) row[key] = p.premium
      }
    }
  }
  const seriesKeys = data ? Object.keys(data.series || {}) : []

  // Cumulative (time-weighted) average price per combo, honestly labeled — NOT a
  // real volume-weighted VWAP. The /multi-straddle series only carries
  // {time, premium}; there is no per-tick traded-volume field anywhere in
  // strike_oi_history (columns: strike, option_type, computed_at, oi,
  // oi_change, ltp) for straddle/strangle premiums, so a true VWAP cannot be
  // computed without fabricating volume. This is a running mean of premium
  // from the start of the loaded window to each point instead.
  if (showAvgPrice && data) {
    for (const key of seriesKeys) {
      const points = (data.series[key] || []).slice().sort((a, b) => a.time.localeCompare(b.time))
      let sum = 0
      let count = 0
      for (const p of points) {
        sum += p.premium
        count += 1
        const bucket = minuteBucket(parseBackendTime(p.time))
        if (bucket != null && merged[bucket]) merged[bucket][`${key}_avg`] = +(sum / count).toFixed(2)
      }
    }
  }

  // Call/Put OI overlay for the strikes involved in the current combos
  if (showOiOverlay && oiData) {
    for (const [key, points] of Object.entries(oiData.series || {})) {
      for (const p of points) {
        const row = getBucket(p.time)
        if (row) row[`OI_${key}`] = p.oi
      }
    }
  }

  const chartData = Object.values(merged).sort((a, b) => a._ts - b._ts)
  const avgKeys = showAvgPrice && data ? seriesKeys.map(k => `${k}_avg`) : []
  const oiKeys = showOiOverlay && oiData ? Object.keys(oiData.series || {}).map(k => `OI_${k}`) : []

  // "At a glance" read across the loaded combos — which one carries the most
  // premium right now and how sharply it's moved since the window started.
  // Tone is 'warn'/'neutral' (rate-of-change magnitude), never bullish/bearish —
  // a rising straddle premium reflects IV/time, not a directional price call.
  const straddleInsight = (() => {
    if (!data || seriesKeys.length === 0) return null
    const spans = seriesKeys
      .map(k => {
        const pts = (data.series[k] || []).slice().sort((a, b) => a.time.localeCompare(b.time))
        return pts.length ? { key: k, first: pts[0].premium, last: pts[pts.length - 1].premium } : null
      })
      .filter(Boolean)
    if (spans.length === 0) return null
    const richest = spans.reduce((a, b) => (b.last > a.last ? b : a))
    const chg = richest.first > 0 ? ((richest.last - richest.first) / richest.first) * 100 : 0
    return {
      text: `${richest.key} carries the highest combined premium at ${richest.last.toFixed(2)}, ${chg >= 0 ? 'up' : 'down'} ${Math.abs(chg).toFixed(1)}% from the start of this session's loaded window.`,
      tone: Math.abs(chg) >= 10 ? 'warn' : 'neutral',
    }
  })()

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '0.6rem' }}>
      <div className="glass-panel panel panel--compact">
        <div style={{ fontSize: 'var(--type-micro)', color: 'var(--text-muted)', letterSpacing: '0.08em', textTransform: 'uppercase', marginBottom: '0.6rem' }}>
          Multi Straddle/Strangle — {symbol} (compare up to {MAX_COMBOS} combos)
        </div>

        <div style={{ display: 'flex', gap: '0.5rem', alignItems: 'center', flexWrap: 'wrap', marginBottom: '0.6rem' }}>
          <label style={{ fontSize: 'var(--type-micro)', color: 'var(--text-muted)', textTransform: 'uppercase' }}>CE Strike</label>
          <select
            value={ceStrike ?? ''}
            onChange={e => setCeStrike(Number(e.target.value))}
            style={{
              fontSize: 'var(--type-label)', padding: '0.3rem 0.5rem', borderRadius: '6px',
              background: 'rgba(255,255,255,0.03)', border: '1px solid var(--color-border)',
              color: '#E2E8F0', fontFamily: 'var(--font-mono)',
            }}
          >
            {availableStrikes.map(s => <option key={s} value={s} style={{ background: 'var(--color-bg-primary)', color: '#E2E8F0' }}>{s}</option>)}
          </select>

          <label style={{ fontSize: 'var(--type-micro)', color: 'var(--text-muted)', textTransform: 'uppercase' }}>PE Strike</label>
          <select
            value={peStrike ?? ''}
            onChange={e => setPeStrike(Number(e.target.value))}
            style={{
              fontSize: 'var(--type-label)', padding: '0.3rem 0.5rem', borderRadius: '6px',
              background: 'rgba(255,255,255,0.03)', border: '1px solid var(--color-border)',
              color: '#E2E8F0', fontFamily: 'var(--font-mono)',
            }}
          >
            {availableStrikes.map(s => <option key={s} value={s} style={{ background: 'var(--color-bg-primary)', color: '#E2E8F0' }}>{s}</option>)}
          </select>

          <button
            onClick={addCombo}
            disabled={combos.length >= MAX_COMBOS}
            style={{
              fontSize: 'var(--type-label)', padding: '0.3rem 0.6rem', borderRadius: '6px',
              cursor: combos.length >= MAX_COMBOS ? 'not-allowed' : 'pointer',
              background: 'rgba(74,127,179,0.15)', border: '1px solid rgba(74,127,179,0.4)',
              color: 'var(--color-accent-blue)', opacity: combos.length >= MAX_COMBOS ? 0.4 : 1,
            }}
          >
            + Add Combo
          </button>

          <button
            onClick={addAtmStraddle}
            disabled={combos.length >= MAX_COMBOS}
            style={{
              fontSize: 'var(--type-label)', padding: '0.3rem 0.6rem', borderRadius: '6px',
              cursor: combos.length >= MAX_COMBOS ? 'not-allowed' : 'pointer',
              background: 'rgba(201,180,115,0.15)', border: '1px solid rgba(201,180,115,0.4)',
              color: 'var(--color-warning)', opacity: combos.length >= MAX_COMBOS ? 0.4 : 1,
            }}
          >
            Straddle at ATM
          </button>
        </div>

        <div style={{ display: 'flex', gap: '1rem', flexWrap: 'wrap', marginBottom: '0.6rem', alignItems: 'center' }}>
          <label style={{ display: 'flex', alignItems: 'center', gap: '0.3rem', fontSize: 'var(--type-label)', color: '#94A3B8', cursor: 'pointer' }}>
            <input type="checkbox" checked={showAvgPrice} onChange={e => setShowAvgPrice(e.target.checked)} />
            Cumulative avg price overlay
          </label>
          <label style={{ display: 'flex', alignItems: 'center', gap: '0.3rem', fontSize: 'var(--type-label)', color: '#94A3B8', cursor: 'pointer' }}>
            <input type="checkbox" checked={showOiOverlay} onChange={e => setShowOiOverlay(e.target.checked)} />
            Call/Put OI overlay
          </label>
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.3rem' }}>
            <span style={{ fontSize: 'var(--type-label)', color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.04em' }}>History</span>
            {HISTORY_OPTIONS.map(opt => (
              <button key={opt.value} onClick={() => setHours(opt.value)} style={{
                fontSize: 'var(--type-micro)', padding: '0.25rem 0.55rem', borderRadius: '6px', cursor: 'pointer',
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
        {hours > 8 && (
          <div style={{ fontSize: 'var(--type-label)', color: 'var(--text-muted)', marginBottom: '0.4rem' }}>
            Only near-ATM strikes are persisted each cycle — a strike that drifted far from ATM on an earlier
            day may show gaps for that stretch even within the selected window.
          </div>
        )}

        <div style={{ display: 'flex', gap: '0.4rem', flexWrap: 'wrap' }}>
          {combos.map((spec, i) => {
            const [ce, pe] = spec.split(':')
            const label = ce === pe ? ce : `${ce}/${pe}`
            return (
              <div key={spec} style={{
                display: 'flex', alignItems: 'center', gap: '0.35rem',
                fontSize: 'var(--type-label)', padding: '0.25rem 0.5rem', borderRadius: '6px',
                fontFamily: 'var(--font-mono)',
                background: 'rgba(255,255,255,0.03)',
                border: `1px solid ${LINE_COLORS[i % LINE_COLORS.length]}66`,
                color: LINE_COLORS[i % LINE_COLORS.length],
              }}>
                {label}
                <span
                  onClick={() => removeCombo(spec)}
                  style={{ cursor: 'pointer', color: 'var(--text-muted)', marginLeft: '0.15rem' }}
                >
                  ✕
                </span>
              </div>
            )
          })}
        </div>
      </div>

      {combos.length === 0 ? (
        <div className="glass-panel panel panel--spacious" style={{textAlign: 'center'}}>
          <div style={{ color: 'var(--text-muted)', fontSize: 'var(--type-label)' }}>
            Add a straddle or strangle combo to compare premiums.
          </div>
        </div>
      ) : !data ? (
        <LoadingSkeleton />
      ) : chartData.length <= 1 ? (
        <div className="glass-panel panel panel--spacious" style={{textAlign: 'center'}}>
          <div style={{ color: 'var(--text-muted)', fontSize: 'var(--type-label)' }}>
            Not enough history yet for the selected combos — accumulates through the trading session.
          </div>
        </div>
      ) : (
        <>
          <FullscreenPanel title="Combined Premium — Selected Combos">
            {straddleInsight && (
              <div style={{ marginBottom: '0.6rem' }}>
                <InsightBanner text={straddleInsight.text} tone={straddleInsight.tone} icon="🔀" />
              </div>
            )}
            <ResponsiveContainer width="100%" height={260}>
              <ComposedChart data={chartData} syncId="multi-straddle-time" syncMethod="value">
                <CartesianGrid strokeDasharray="3 3" stroke="rgba(255,255,255,0.05)" />
                <XAxis dataKey="time" tick={{ fontSize: 11, fill: '#8A9CB5' }} />
                <YAxis yAxisId="left" tick={{ fontSize: 11, fill: '#8A9CB5' }} />
                <YAxis yAxisId="right" orientation="right" tick={{ fontSize: 11, fill: '#8A9CB5' }} />
                <Tooltip contentStyle={{ background: 'var(--color-bg-primary)', border: '1px solid rgba(255,255,255,0.08)', fontSize: 'var(--type-label)' }} />
                <Legend wrapperStyle={{ fontSize: 'var(--type-label)' }} />
                {seriesKeys.map((key, i) => (
                  <Line key={key} dataKey={key} yAxisId="left" name={key} stroke={LINE_COLORS[i % LINE_COLORS.length]} strokeWidth={2} connectNulls
                    dot={({ index, cx, cy, payload }) => {
                      if (index !== chartData.length - 1) return null
                      const v = payload[key]
                      if (v == null) return null
                      return (
                        <g>
                          <circle cx={cx} cy={cy} r={3} fill={LINE_COLORS[i % LINE_COLORS.length]} stroke="none" />
                          <text x={cx + 6} y={cy + 1} fill={LINE_COLORS[i % LINE_COLORS.length]} fontSize={10} fontFamily="var(--font-mono)" fontWeight={600}>
                            {v.toFixed(2)}
                          </text>
                        </g>
                      )
                    }}
                  />
                ))}
                {avgKeys.map((key, i) => (
                  <Line
                    dataKey={key} yAxisId="left" name={key.replace('_avg', ' (cum. avg)')}
                    stroke={LINE_COLORS[i % LINE_COLORS.length]} strokeWidth={1.5} strokeDasharray="4 3" connectNulls
                    dot={({ index, cx, cy, payload }) => {
                      if (index !== chartData.length - 1) return null
                      const v = payload[key]
                      if (v == null) return null
                      return (
                        <g>
                          <circle cx={cx} cy={cy} r={2.5} fill={LINE_COLORS[i % LINE_COLORS.length]} stroke="none" opacity={0.7} />
                          <text x={cx + 6} y={cy + 1} fill={LINE_COLORS[i % LINE_COLORS.length]} fontSize={10} fontFamily="var(--font-mono)" fontWeight={600} opacity={0.7}>
                            {v.toFixed(2)}
                          </text>
                        </g>
                      )
                    }}
                  />
                ))}
              </ComposedChart>
            </ResponsiveContainer>
            {showAvgPrice && (
              <div style={{ marginTop: '0.5rem', fontSize: 'var(--type-micro)', color: 'var(--text-muted)', lineHeight: 1.4 }}>
                Note: dashed lines are a cumulative time-weighted average premium (running mean from the start of
                the loaded window), not a true volume-weighted VWAP — no per-tick traded-volume field exists for
                straddle/strangle premiums in this system, so a real VWAP is not computed here.
              </div>
            )}
          </FullscreenPanel>

          {oiKeys.length > 0 && (
            <FullscreenPanel title="Call/Put OI — Selected Strikes">
              <ResponsiveContainer width="100%" height={180}>
                <ComposedChart data={chartData} syncId="multi-straddle-time" syncMethod="value">
                  <CartesianGrid strokeDasharray="3 3" stroke="rgba(255,255,255,0.05)" />
                  <XAxis dataKey="time" tick={{ fontSize: 11, fill: '#8A9CB5' }} />
                  <YAxis yAxisId="left" tick={{ fontSize: 11, fill: '#8A9CB5' }} tickFormatter={v => v >= 1e5 ? `${(v / 1e5).toFixed(1)}L` : v} />
                  <YAxis yAxisId="right" orientation="right" tick={{ fontSize: 11, fill: '#8A9CB5' }} tickFormatter={v => v >= 1e5 ? `${(v / 1e5).toFixed(1)}L` : v} />
                  <Tooltip contentStyle={{ background: 'var(--color-bg-primary)', border: '1px solid rgba(255,255,255,0.08)', fontSize: 'var(--type-label)' }} />
                  <Legend wrapperStyle={{ fontSize: 'var(--type-micro)' }} />
                  {oiKeys.map((key, i) => {
                    const isPe = key.endsWith('PE')
                    return (
                      <React.Fragment key={key}>
                        <Line
                          dataKey={key} yAxisId="left" name={key.replace('OI_', '') + ' OI'}
                          stroke={isPe ? '#DD6B20' : '#4FD1C5'} strokeWidth={1.5} strokeDasharray="2 2" dot={false}
                          opacity={0.6 + 0.1 * (i % 3)} connectNulls
                        />
                        <Line
                          dataKey={key} yAxisId="right" stroke="transparent" strokeWidth={0} dot={false} activeDot={false} legendType="none" connectNulls
                        />
                      </React.Fragment>
                    )
                  })}
                </ComposedChart>
              </ResponsiveContainer>
            </FullscreenPanel>
          )}
        </>
      )}
    </div>
  )
}
