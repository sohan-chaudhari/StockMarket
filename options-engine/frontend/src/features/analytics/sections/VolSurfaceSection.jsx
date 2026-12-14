import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ResponsiveContainer, LineChart, CartesianGrid, XAxis, YAxis, Tooltip, Line, ReferenceLine } from 'recharts'
import useMarketStore from '../../../stores/marketStore'
import useAnalyticsStore from '../../../stores/analyticsStore'
import { pollWhileVisible } from '../../../utils/pollWhileVisible'
import { fetchVolSurface } from '../../../services/analyticsApi'
import InsightBanner from '../InsightBanner'
import AnalyticsMetric from '../AnalyticsMetric'
import FullscreenPanel from '../FullscreenPanel'
import LoadingSkeleton from '../LoadingSkeleton'

// Contango (near-dated IV < far-dated IV) is the normal/calm state; an
// inverted term structure (near > far) usually signals an imminent event
// (results, macro data, expiry-week positioning) pricing extra near-term
// uncertainty — a genuinely useful "what to look at" read for a term
// structure page, derived purely from the term_structure array already
// in the response (first vs. last by DTE).
function buildTermStructureInsight(termStructure) {
  if (!termStructure || termStructure.length < 2) return null
  const sorted = [...termStructure].sort((a, b) => a.dte - b.dte)
  const near = sorted[0]
  const far = sorted[sorted.length - 1]
  if (near.atm_iv == null || far.atm_iv == null) return null
  const diff = near.atm_iv - far.atm_iv
  if (Math.abs(diff) < 0.3) {
    return { text: `Term structure is flat (${near.expiry} ${near.atm_iv}% vs ${far.expiry} ${far.atm_iv}%) — no strong near/far vol skew right now.`, tone: 'neutral' }
  }
  if (diff > 0) {
    return {
      text: `Inverted term structure — near-dated ${near.expiry} IV (${near.atm_iv}%) is ${diff.toFixed(1)}pp above far-dated ${far.expiry} (${far.atm_iv}%), often a sign of an imminent event or expiry-week positioning pricing extra near-term uncertainty.`,
      tone: 'warn',
    }
  }
  return {
    text: `Normal contango — near-dated ${near.expiry} IV (${near.atm_iv}%) sits ${Math.abs(diff).toFixed(1)}pp below far-dated ${far.expiry} (${far.atm_iv}%), the typical calm-market shape.`,
    tone: 'neutral',
  }
}

// DTE-based colour: near-dated → cool (teal/blue), far-dated → warm (amber/red).
// Makes the term structure visible at a glance.
function dteColor(dte, minDte, maxDte) {
  const range = Math.max(1, maxDte - minDte)
  const t = (dte - minDte) / range  // 0 = near, 1 = far
  const h = 185 - t * 40            // teal 185° → amber 145°
  const s = 65 + t * 15
  const l = 50 + t * 8
  return `hsl(${h},${s}%,${l}%)`
}

// Build a unified array where each row = one strike, columns = per-expiry IV.
// Each backend point carries an option_type (CE/PE); a real IV smile needs
// exactly one side per strike (OTM puts below spot, OTM/ATM calls at or
// above spot) -- picking whichever type happened to appear first in the
// array, as this used to, silently mixes CE and PE onto the same curve and
// produces an arbitrary shape rather than a real smile. ITM options are
// avoided by construction here since OTM quotes have tighter spreads and
// more reliable IV.
function buildSurfaceChartData(points, spot) {
  const map = new Map()
  for (const p of points) {
    if (!map.has(p.expiry)) map.set(p.expiry, { dte: p.dte, rows: [] })
    map.get(p.expiry).rows.push(p)
  }
  const sorted = [...map.entries()].sort((a, b) => a[1].dte - b[1].dte)
  const allStrikes = [...new Set(points.map(p => p.strike))].sort((a, b) => a - b)
  const chartData = allStrikes.map(strike => {
    const row = { strike }
    const preferredType = spot > 0 && strike < spot ? 'PE' : 'CE'
    for (const [expiry, { rows }] of sorted) {
      const found = rows.find(r => r.strike === strike && r.option_type === preferredType)
        || rows.find(r => r.strike === strike)
      row[expiry] = found ? found.iv : null
    }
    return row
  })
  const minDte = sorted.length > 0 ? sorted[0][1].dte : 0
  const maxDte = sorted.length > 0 ? sorted[sorted.length - 1][1].dte : 0
  const expiryInfo = sorted.map(([expiry, { dte }]) => ({ expiry, dte, color: dteColor(dte, minDte, maxDte) }))
  return { chartData, expiryInfo }
}

export default function VolSurfaceSection() {
  const symbol = useMarketStore(s => s.symbol)
  const surface = useAnalyticsStore(s => s.volSurface)
  const setVolSurface = useAnalyticsStore(s => s.setVolSurface)
  const setError = useAnalyticsStore(s => s.setError)

  const [selected, setSelected] = useState([])
  const initRef = useRef(false)

  const refresh = useCallback(async () => {
    try {
      const data = await fetchVolSurface(symbol)
      setVolSurface(data)
      setError(null)
    } catch (e) {
      setError(e.message)
    }
  }, [symbol, setVolSurface, setError])

  useEffect(() => {
    refresh()
    // Backend only recomputes the vol surface every 1800s (30min,
    // compute_vol_surface job) — 120s polling gives 15x headroom instead of
    // the previous 60x oversampling at 30s.
    const stop = pollWhileVisible(refresh, 120000)
    return stop
  }, [refresh])

  const points = useMemo(() => (surface?.surface || []), [surface])
  const spot = surface?.spot || 0
  const { chartData, expiryInfo } = useMemo(() => buildSurfaceChartData(points, spot), [points, spot])
  const allExpiries = useMemo(() => expiryInfo.map(e => e.expiry), [expiryInfo])

  if (!surface) return <LoadingSkeleton label={`Vol Surface — ${symbol} (computed every 30 min during market hours)`} />

  // Initialise selected to all expiries on the render when data first arrives
  if (allExpiries.length > 0 && !initRef.current) {
    initRef.current = true
    setSelected(allExpiries)
  }

  const hasChart = chartData.length > 1 && expiryInfo.length > 0

  const termInsight = buildTermStructureInsight(surface.term_structure)
  const nearTerm = surface.term_structure && surface.term_structure.length > 0
    ? [...surface.term_structure].sort((a, b) => a.dte - b.dte)[0]
    : null

  // ATM strike: nearest listed strike to the real live spot. The previous
  // "minimum IV on the shortest-dated expiry" heuristic assumes a convex
  // smile (IV lowest exactly at ATM) and silently picks the wrong strike on
  // a monotonic/skewed day where that assumption doesn't hold -- spot is
  // already known precisely (surface.spot), so there's no need to infer it.
  let atmStrike = null
  if (spot > 0 && chartData.length > 0) {
    atmStrike = chartData.reduce((best, row) =>
      Math.abs(row.strike - spot) < Math.abs(best.strike - spot) ? row : best, chartData[0]).strike
  }

  const fetchedAtLabel = (() => {
    if (!surface.fetched_at) return null
    try {
      const d = new Date(surface.fetched_at)
      return d.toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' })
    } catch {
      return null
    }
  })()

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '0.6rem' }}>
      {fetchedAtLabel && (
        <div style={{ fontSize: 'var(--type-micro)', color: 'var(--text-muted)', textAlign: 'right' }}>
          {surface.live === false && <span style={{ color: '#DD6B20' }}>(last snapshot) </span>}
          Surface as of {fetchedAtLabel} — refreshed every 30 min
        </div>
      )}
      {nearTerm && (
        <div className="glass-panel glass-panel--primary panel panel--compact">
          <AnalyticsMetric label={`Near-Dated ATM IV — ${nearTerm.expiry} (DTE ${nearTerm.dte})`} value={`${nearTerm.atm_iv}%`} hero />
        </div>
      )}
      {termInsight && <InsightBanner text={termInsight.text} tone={termInsight.tone} icon="📈" />}

      <div className="glass-panel panel panel--compact">
        <div style={{ fontSize: 'var(--type-micro)', color: 'var(--text-muted)', letterSpacing: '0.08em', textTransform: 'uppercase', marginBottom: '0.6rem' }}>
          Term Structure — ATM IV
        </div>
        <div style={{ display: 'flex', gap: '1rem', flexWrap: 'wrap' }}>
          {(surface.term_structure || []).map(t => (
            <div key={t.expiry} style={{ minWidth: '100px' }}>
              <div style={{ fontSize: 'var(--type-micro)', color: 'var(--text-muted)' }}>{t.expiry} (DTE {t.dte})</div>
              <div style={{ fontFamily: 'var(--font-mono)', fontSize: 'var(--type-body)', fontWeight: 700, color: '#E2E8F0' }}>{t.atm_iv}%</div>
            </div>
          ))}
          {(!surface.term_structure || surface.term_structure.length === 0) && (
            <div style={{ color: 'var(--text-muted)', fontSize: 'var(--type-label)' }}>No term structure data yet.</div>
          )}
        </div>
      </div>

      {hasChart && (
        <FullscreenPanel title="IV Smile — Strike × Expiry" className="glass-panel glass-panel--primary">
          <div style={{ marginBottom: '0.75rem' }}>
            <div style={{ display: 'flex', gap: '0.35rem', flexWrap: 'wrap', alignItems: 'center' }}>
              <span style={{ fontSize: 'var(--type-micro)', color: 'var(--text-muted)', marginRight: '0.3rem' }}>Expiry:</span>
              {expiryInfo.map(({ expiry, dte, color }) => {
                const active = selected.includes(expiry)
                return (
                  <button
                    key={expiry}
                    onClick={() => {
                      setSelected(prev =>
                        prev.includes(expiry)
                          ? prev.filter(e => e !== expiry)
                          : [...prev, expiry]
                      )
                    }}
                    style={{
                      fontSize: 'var(--type-micro)', fontFamily: 'var(--font-mono)', cursor: 'pointer',
                      padding: '0.25rem 0.55rem', borderRadius: '999px',
                      background: active ? `${color}22` : 'rgba(255,255,255,0.03)',
                      border: active ? `1px solid ${color}66` : '1px solid rgba(255,255,255,0.08)',
                      color: active ? color : 'var(--text-muted)',
                      transition: 'all 0.15s',
                    }}
                  >
                    {expiry.slice(0, 5)} (DTE {dte})
                  </button>
                )
              })}
              <button
                onClick={() => setSelected(selected.length === expiryInfo.length ? [] : allExpiries)}
                style={{
                  fontSize: 'var(--type-label)', cursor: 'pointer', marginLeft: '0.3rem',
                  padding: '0.2rem 0.5rem', borderRadius: '4px',
                  background: 'rgba(255,255,255,0.03)',
                  border: '1px solid rgba(255,255,255,0.08)',
                  color: '#94A3B8',
                }}
              >
                {selected.length === expiryInfo.length ? 'Deselect All' : 'Select All'}
              </button>
            </div>
          </div>
          <ResponsiveContainer width="100%" height={380}>
            <LineChart data={chartData}>
              <CartesianGrid strokeDasharray="3 3" stroke="rgba(255,255,255,0.04)" />
              <XAxis
                dataKey="strike"
                tick={{ fontSize: 11, fill: '#8A9CB5' }}
                label={{ value: 'Strike', position: 'insideBottomRight', offset: -5, style: { fill: '#8A9CB5', fontSize: 10 } }}
              />
              <YAxis
                tick={{ fontSize: 11, fill: '#8A9CB5' }}
                domain={['auto', 'auto']}
                tickFormatter={v => `${v}%`}
                label={{ value: 'Implied Volatility (%)', angle: -90, position: 'insideLeft', offset: 5, style: { fill: '#8A9CB5', fontSize: 10 } }}
              />
              <Tooltip
                contentStyle={{ background: 'var(--color-bg-primary)', border: '1px solid rgba(255,255,255,0.08)', fontSize: 'var(--type-label)', borderRadius: '6px' }}
                formatter={(value, name) => [`${value != null ? value.toFixed(1) : '--'}%`, name]}
                labelFormatter={strike => `Strike ${strike}`}
              />
              {atmStrike != null && (
                <ReferenceLine
                  x={atmStrike}
                  stroke="#E2E8F0"
                  strokeDasharray="4 3"
                  strokeOpacity={0.4}
                  label={{ value: 'ATM', fontSize: 'var(--type-micro)', fill: '#E2E8F0', position: 'top' }}
                />
              )}
              {expiryInfo.map(({ expiry, dte, color }) => {
                if (!selected.includes(expiry)) return null
                return (
                  <Line key={expiry} dataKey={expiry} name={`${expiry.slice(0, 5)} (DTE ${dte})`} stroke={color} strokeWidth={2} dot={false} connectNulls />
                )
              })}
            </LineChart>
          </ResponsiveContainer>
        </FullscreenPanel>
      )}
    </div>
  )
}
