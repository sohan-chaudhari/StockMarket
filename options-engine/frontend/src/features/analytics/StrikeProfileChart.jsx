import React, { useMemo } from 'react'
import { ResponsiveContainer, ComposedChart, CartesianGrid, XAxis, YAxis, Tooltip, Bar, Line, ReferenceLine, Legend } from 'recharts'

function fmtAxis(v) {
  const a = Math.abs(v)
  if (a >= 1e7) return `${(v / 1e7).toFixed(1)}Cr`
  if (a >= 1e5) return `${(v / 1e5).toFixed(1)}L`
  if (a >= 1e3) return `${(v / 1e3).toFixed(0)}K`
  return v
}

// Generalized per-strike call/put bar chart, shared by GEX/DEX/VEX/Charm.
//
// 2026-11-02: the display window is now anchored on SPOT (via the backend's
// `band` {lower, upper, atm_strike, strike_step}) instead of being re-sliced
// around a reference level (max pain). Previously the chart always showed the
// 12 strikes nearest max pain and drew no spot line at all, so after NIFTY
// moved the whole chart appeared frozen around an unrelated price range.
//
// Data can arrive two ways:
//  - `profile`: flat per-contract array from the API
//    ([{strike, option_type, [valueKey], ...}]) — grouped here into one row
//    per strike with separate call/put bars.
//  - `rows`: already grouped ([{strike, call, put}]) — used by GEX, whose
//    backend gex_profile ships pre-grouped call_gex/put_gex per strike.
//
// `referenceLines`: [{x, label, color}] for walls / flips (drawn by default).
export default function StrikeProfileChart({
  profile, rows: prebuiltRows, valueKey,
  referenceX, referenceLabel, referenceLines = [],
  spotX, band,
  showCumulative = false, height = 240, strikeWindow = 12,
  activeStrike,
}) {
  const rows = useMemo(() => {
    let base
    if (prebuiltRows) {
      base = [...prebuiltRows]
    } else {
      const byStrike = new Map()
      for (const p of profile || []) {
        const strike = p.strike
        if (!byStrike.has(strike)) byStrike.set(strike, { strike, call: 0, put: 0 })
        const row = byStrike.get(strike)
        const v = Number(p[valueKey]) || 0
        if (p.option_type === 'CE') row.call = v
        else if (p.option_type === 'PE') row.put = v
      }
      base = [...byStrike.values()]
    }
    base.sort((a, b) => a.strike - b.strike)

    // Prefer the exact strike window from the backend (ATM ±7, re-anchored to
    // spot every cycle); fall back to lower/upper, then to the old
    // "nearest referenceX" behaviour only when no band is available.
    if (band && Array.isArray(band.strikes) && band.strikes.length) {
      const allowed = new Set(band.strikes.map(Number))
      const inBand = base.filter(r => allowed.has(Number(r.strike)))
      if (inBand.length) base = inBand
    } else if (band && band.lower != null && band.upper != null) {
      const inBand = base.filter(r => r.strike >= band.lower && r.strike <= band.upper)
      if (inBand.length) base = inBand
    } else if (referenceX && base.length > strikeWindow) {
      base.sort((a, b) => Math.abs(a.strike - referenceX) - Math.abs(b.strike - referenceX))
      base = base.slice(0, strikeWindow).sort((a, b) => a.strike - b.strike)
    }

    if (showCumulative) {
      let c = 0
      base = base.map(r => { c += (r.call || 0) + (r.put || 0); return { ...r, cumulative: Math.round(c) } })
    }
    return base
  }, [profile, prebuiltRows, valueKey, referenceX, strikeWindow, showCumulative, band])

  if (rows.length === 0) return null

  const spot = spotX ?? null

  return (
    <ResponsiveContainer width="100%" height={height}>
      <ComposedChart data={rows}>
        <CartesianGrid strokeDasharray="3 3" stroke="rgba(255,255,255,0.05)" />
        <XAxis dataKey="strike" tick={{ fontSize: 11, fill: '#8A9CB5' }} />
        <YAxis tick={{ fontSize: 11, fill: '#8A9CB5' }} tickFormatter={fmtAxis} />
        {showCumulative && <YAxis yAxisId="cum" orientation="right" tick={{ fontSize: 11, fill: 'var(--color-warning)' }} tickFormatter={fmtAxis} />}
        <Tooltip
          contentStyle={{ background: 'var(--color-bg-primary)', border: '1px solid rgba(255,255,255,0.08)', fontSize: 'var(--type-label)' }}
          formatter={(v) => Number(v).toLocaleString('en-IN', { maximumFractionDigits: 0 })}
        />
        <Legend wrapperStyle={{ fontSize: 'var(--type-label)' }} />
        {spot != null && (
          <ReferenceLine
            x={spot}
            stroke="#E2E8F0"
            strokeWidth={1.5}
            label={{ value: `SPOT ${Math.round(spot).toLocaleString('en-IN')}`, fontSize: 'var(--type-micro)', fill: '#E2E8F0', position: 'top' }}
          />
        )}
        {referenceX && referenceX !== spot && (
          <ReferenceLine x={referenceX} stroke="#94A3B8" strokeDasharray="3 3" label={{ value: referenceLabel || '', fontSize: 'var(--type-micro)', fill: '#94A3B8', position: 'insideTopLeft' }} />
        )}
        {referenceLines.filter(rl => rl && rl.x != null).map((rl) => (
          <ReferenceLine
            key={`${rl.x}-${rl.label}`}
            x={rl.x}
            stroke={rl.color || 'var(--color-warning)'}
            strokeWidth={1.5}
            strokeDasharray="4 2"
            label={{ value: rl.label, fontSize: 'var(--type-micro)', fill: rl.color || 'var(--color-warning)', position: 'insideTopRight' }}
          />
        ))}
        {activeStrike != null && activeStrike !== referenceX && (
          <ReferenceLine x={activeStrike} stroke="#E2E8F0" strokeOpacity={0.55} strokeDasharray="2 2" label={{ value: activeStrike, fontSize: 'var(--type-micro)', fill: '#E2E8F0', position: 'bottom' }} />
        )}
        <Bar dataKey="call" name="Call" fill="var(--instrument-call)" radius={[2, 2, 0, 0]} />
        <Bar dataKey="put" name="Put" fill="var(--instrument-put)" radius={[2, 2, 0, 0]} />
        {showCumulative && (
          <Line yAxisId="cum" dataKey="cumulative" name="Cumulative Net" stroke="var(--color-warning)" strokeWidth={1.5} dot={false} />
        )}
      </ComposedChart>
    </ResponsiveContainer>
  )
}
