import { useMemo, useState } from 'react'
import {
  AreaChart, Area, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer,
} from 'recharts'
import { theme } from '../../lib/theme'
import { axisTick } from '../viz'
import { sleeveColor, sleeveLabel, sleeveLineColor } from '../../lib/recommendColors'
import { sleeveTooltipSorter } from '../../lib/chartOrder'

/**
 * Portfolio visuals for the Recommendations page. Each is a pure props-in
 * component so the page stays declarative and every chart is testable.
 *
 * Charts follow the researched mapping (Data Viz Project / FT Visual Vocabulary):
 *  - allocation  → 100% stacked bar (runner-up: treemap) — part-to-whole
 *  - risk        → paired bars (capital share vs risk share) — the "8% of the
 *                  money, 25% of the risk" insight
 *  - correlation → heatmap
 *  - glide path  → stacked area over time
 *  - hedge       → dumbbell (with vs without the defensive sleeves)
 */

/* ── Allocation: 100% stacked bar, with a treemap toggle ───────────────────── */
export function SleeveAllocationBar({ policy, funds = [] }) {
  const [view, setView] = useState('bar')
  const sleeves = (policy?.sleeves || []).filter((s) => s.realised > 0 || s.target > 0)
  const nameById = Object.fromEntries(funds.map((f) => [String(f.scheme_id), f.fund_name || f.scheme_name || `#${f.scheme_id}`]))
  const bySleeve = useMemo(() => {
    const out = {}
    for (const f of funds) {
      const s = f.sleeve || 'other'
      out[s] = out[s] || []
      out[s].push(f)
    }
    return out
  }, [funds])

  if (!sleeves.length) {
    return <Unavailable what="Allocation" why="No sleeve mix was stored for this session." />
  }

  return (
    <div>
      <div className="mb-2 flex items-center justify-between">
        <span className="text-[0.65rem] uppercase tracking-wide text-[#8A9CB5]">Realised mix (target in brackets)</span>
        <div className="flex gap-1">
          {['bar', 'treemap'].map((v) => (
            <button
              key={v}
              type="button"
              onClick={() => setView(v)}
              aria-pressed={view === v}
              className="rounded px-2 py-0.5 text-[0.65rem] font-medium"
              style={{
                background: view === v ? theme.accent.bgSoft : 'transparent',
                color: view === v ? theme.accent.light : theme.text.muted,
              }}
            >
              {v === 'bar' ? 'Bar' : 'Treemap'}
            </button>
          ))}
        </div>
      </div>

      {view === 'bar' ? (
        <div className="flex h-9 w-full overflow-hidden rounded" role="img" aria-label={`Allocation: ${sleeves.map((s) => `${sleeveLabel(s.sleeve)} ${(s.realised * 100).toFixed(0)}%`).join(', ')}`}>
          {sleeves.map((s) => {
            const w = Math.max(0, s.realised) * 100
            return (
              <div
                key={s.sleeve}
                className="flex items-center justify-center text-[0.65rem] font-semibold text-[#F1F5F9]"
                style={{ width: `${w}%`, background: sleeveColor(s.sleeve), minWidth: w > 0 ? 2 : 0 }}
                title={`${sleeveLabel(s.sleeve)}: ${(s.realised * 100).toFixed(1)}% (target ${(s.target * 100).toFixed(0)}%)`}
              >
                {w >= 8 ? `${(s.realised * 100).toFixed(0)}%` : ''}
              </div>
            )
          })}
        </div>
      ) : (
        <div className="flex h-28 w-full gap-0.5" role="img" aria-label="Allocation treemap by sleeve and fund">
          {sleeves.map((s) => (
            <div key={s.sleeve} className="flex min-w-0 flex-col gap-0.5" style={{ flexGrow: Math.max(s.realised, 0.01) }}>
              <div className="rounded-t px-1.5 py-0.5 text-[0.6rem] font-semibold text-[#F1F5F9]" style={{ background: sleeveColor(s.sleeve) }}>
                {sleeveLabel(s.sleeve)} {(s.realised * 100).toFixed(0)}%
              </div>
              {(bySleeve[s.sleeve] || []).map((f) => (
                <div
                  key={f.scheme_id}
                  className="truncate rounded px-1.5 py-0.5 text-[0.6rem] text-[#CBD2DC]"
                  style={{ background: 'rgba(148,163,184,0.10)', flexGrow: 1 }}
                  title={`${nameById[String(f.scheme_id)]} · ${Number(f.suggested_allocation_percent || 0).toFixed(1)}%`}
                >
                  {nameById[String(f.scheme_id)]}
                </div>
              ))}
            </div>
          ))}
        </div>
      )}

      <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1">
        {sleeves.map((s) => (
          <span key={s.sleeve} className="flex items-center gap-1.5 text-[0.65rem] text-[#94A3B8]">
            <span className="inline-block h-2.5 w-2.5 rounded-sm" style={{ background: sleeveColor(s.sleeve) }} />
            {sleeveLabel(s.sleeve)}
            <span className="text-[#8A9CB5]">({(s.target * 100).toFixed(0)}%)</span>
          </span>
        ))}
      </div>
      <p className="mt-1.5 text-[0.65rem] text-[#8A9CB5]">
        The target is the policy band for this risk level; the realised share is after per-fund and per-category caps.
      </p>
    </div>
  )
}

/* ── Risk contribution: capital share vs risk share (zero-centred) ─────────── */
function Unavailable({ what, why }) {
  return (
    <div className="rounded-lg border border-[rgba(148,163,184,0.12)] bg-[rgba(255,255,255,0.02)] px-3 py-2.5">
      <div className="text-[0.7rem] font-semibold text-[#94A3B8]">{what} unavailable</div>
      <div className="mt-0.5 text-[0.65rem] text-[#8A9CB5]">{why}</div>
    </div>
  )
}

export function RiskContributionBars({ weights = {}, riskContributions = {}, funds = [] }) {
  const nameById = Object.fromEntries(funds.map((f) => [String(f.scheme_id), f.fund_name || f.scheme_name || `#${f.scheme_id}`]))
  const rows = Object.keys(weights).map((sid) => ({
    sid,
    name: nameById[sid] || `#${sid}`,
    weight: Number(weights[sid]) * 100,
    risk: riskContributions[sid] == null ? null : Number(riskContributions[sid]),
  }))
  if (!rows.length) {
    return <Unavailable what="Risk contribution" why="No weights were stored for this session." />
  }
  if (rows.every((r) => r.risk == null)) {
    return <Unavailable what="Risk contribution" why="The covariance matrix was too small to decompose (needs ≥4 funds with history)." />
  }
  rows.sort((a, b) => (b.risk ?? -999) - (a.risk ?? -999))

  // Zero-centred scale: a *diversifying* fund has a NEGATIVE marginal risk
  // contribution, which is real and must not be drawn as an empty bar.
  const maxAbs = Math.max(...rows.flatMap((r) => [Math.abs(r.weight), Math.abs(r.risk ?? 0)]), 1)
  const toPct = (v) => (Math.abs(v) / maxAbs) * 50

  return (
    <div>
      <div className="mb-1 flex items-center justify-between text-[0.6rem] uppercase tracking-wide text-[#8A9CB5]">
        <span>Capital vs risk share</span>
        <span className="flex items-center gap-3">
          <span className="flex items-center gap-1"><span className="inline-block h-2 w-3 rounded-sm" style={{ background: theme.accent.base }} /> capital</span>
          <span className="flex items-center gap-1"><span className="inline-block h-2 w-3 rounded-sm" style={{ background: theme.negative.base }} /> risk</span>
        </span>
      </div>
      <div className="space-y-2">
        {rows.map((r) => {
          const neg = (r.risk ?? 0) < 0
          return (
            <div key={r.sid}>
              <div className="mb-0.5 flex items-baseline justify-between text-[0.65rem]">
                <span className="truncate text-[#94A3B8]" title={r.name}>{r.name}</span>
                <span className="num shrink-0 text-[#8A9CB5]">
                  {r.weight.toFixed(1)}% capital · {r.risk == null ? '—' : `${r.risk.toFixed(1)}% risk`}
                  {neg && <span className="ml-1 text-[#5CD68A]">diversifying</span>}
                </span>
              </div>
              <div className="relative space-y-0.5">
                <div className="absolute inset-y-0 left-1/2 w-px" style={{ background: 'rgba(148,163,184,0.18)' }} />
                <div className="h-1.5 overflow-hidden rounded" style={{ background: 'rgba(148,163,184,0.10)' }}>
                  <span className="block h-full rounded" style={{ marginLeft: '50%', width: `${toPct(r.weight)}%`, background: theme.accent.base }} />
                </div>
                <div className="h-1.5 overflow-hidden rounded" style={{ background: 'rgba(148,163,184,0.10)' }}>
                  {r.risk != null && (
                    <span
                      className="block h-full rounded"
                      style={neg
                        ? { marginLeft: `${50 - toPct(r.risk)}%`, width: `${toPct(r.risk)}%`, background: theme.positive.base }
                        : { marginLeft: '50%', width: `${toPct(r.risk)}%`, background: theme.negative.base }}
                    />
                  )}
                </div>
              </div>
            </div>
          )
        })}
      </div>
      <p className="mt-1.5 text-[0.65rem] text-[#8A9CB5]">
        Zero-centred. A fund whose risk share exceeds its capital share is doing more of the driving than its weight
        suggests; a <span style={{ color: theme.positive.base }}>negative</span> (green, left) share is a genuine
        diversifier — it lowers total portfolio risk.
      </p>
    </div>
  )
}

/* ── Correlation heatmap ──────────────────────────────────────────────────── */
export function CorrelationMini({ correlation, funds = [] }) {
  if (!correlation?.matrix?.length) {
    return <Unavailable what="Correlation" why="Needs at least two funds with overlapping return history." />
  }
  const nameById = Object.fromEntries(funds.map((f) => [String(f.scheme_id), f.fund_name || f.scheme_name || `#${f.scheme_id}`]))
  const short = (id) => {
    const n = nameById[id] || `#${id}`
    return n.length > 14 ? `${n.slice(0, 13)}…` : n
  }
  const cell = (v) => {
    const t = Math.min(1, Math.abs(v))
    const rgb = v >= 0 ? '232,145,145' : '92,214,138'
    return { background: `rgba(${rgb},${0.06 + 0.5 * t})`, color: '#E5E7EB' }
  }

  return (
    <div className="overflow-x-auto">
      <table className="border-collapse text-[0.65rem]" aria-label="Correlation matrix of the recommended funds">
        <thead>
          <tr>
            <th className="px-2 py-1" />
            {correlation.labels.map((l) => (
              <th key={l} className="px-2 py-1 text-left font-semibold text-[#8A9CB5]" title={nameById[l]}>{short(l)}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {correlation.labels.map((r, i) => (
            <tr key={r}>
              <th className="px-2 py-1 text-right font-medium text-[#94A3B8]" title={nameById[r]}>{short(r)}</th>
              {correlation.labels.map((c, j) => (
                <td key={c} className="num px-2 py-1 text-center" style={i === j ? { background: 'rgba(148,163,184,0.08)', color: theme.text.muted } : cell(correlation.matrix[i][j])}>
                  {i === j ? '—' : correlation.matrix[i][j].toFixed(2)}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
      <p className="mt-1.5 text-[0.65rem] text-[#8A9CB5]">
        Monthly-return correlation over the construction window. Green = diversifying (low/negative), red = correlated.
      </p>
    </div>
  )
}

/* ── Glide path ───────────────────────────────────────────────────────────── */
export function GlidePathChart({ glidePath = [] }) {
  if (glidePath.length < 2) {
    return <Unavailable what="Glide path" why="Requires a goal date and an allocation policy." />
  }
  const data = glidePath.map((p) => ({
    years: p.years_left,
    equity: (p.equity || 0) * 100,
    debt: (p.debt || 0) * 100,
    gold: (p.gold || 0) * 100,
    arbitrage: (p.arbitrage || 0) * 100,
  }))
  return (
    <div role="img" aria-label="Glide path: how the target allocation de-risks as the goal approaches">
      <div style={{ height: 200 }}>
        <ResponsiveContainer width="100%" height="100%">
          <AreaChart data={data} margin={{ top: 8, right: 12, bottom: 18, left: 0 }}>
            <CartesianGrid stroke="rgba(148,163,184,0.06)" />
            <XAxis dataKey="years" tick={axisTick} axisLine={false} tickLine={false} reversed tickFormatter={(v) => `${Math.round(v)}y`} />
            <YAxis tick={axisTick} axisLine={false} tickLine={false} width={34} tickFormatter={(v) => `${v}%`} />
            <Tooltip itemSorter={sleeveTooltipSorter} formatter={(v, n) => [`${Number(v).toFixed(0)}%`, sleeveLabel(n)]} />
            {['equity', 'debt', 'gold', 'arbitrage'].map((s) => (
              <Area key={s} type="monotone" dataKey={s} stackId="1" stroke={sleeveLineColor(s)} fill={sleeveColor(s)} fillOpacity={0.55} isAnimationActive={false} />
            ))}
          </AreaChart>
        </ResponsiveContainer>
      </div>
      <p className="mt-1 text-[0.65rem] text-[#8A9CB5]">
        Left = today, right = the goal date. Equity de-risks into debt/gold/arbitrage as time runs out (a design choice, not a law).
      </p>
    </div>
  )
}

/* ── Hedge dumbbell ───────────────────────────────────────────────────────── */
export function HedgeDumbbell({ hedge }) {
  if (!hedge) {
    return <Unavailable what="Hedge" why="Needs at least one defensive sleeve in the book." />
  }
  const w = hedge.with_sleeves || {}
  const o = hedge.without_sleeves || {}
  const max = Math.max(w.volatility || 0, o.volatility || 0, 1)
  const pos = (v) => `${(Math.max(0, v) / max) * 100}%`

  return (
    <div>
      <div className="relative h-10" role="img" aria-label={`Volatility with defensive sleeves ${w.volatility}% versus without ${o.volatility}%`}>
        <div className="absolute left-0 right-0 top-1/2 h-px" style={{ background: 'rgba(148,163,184,0.18)' }} />
        <span className="absolute top-1/2 h-1 -translate-y-1/2 rounded" style={{ left: pos(Math.min(w.volatility, o.volatility)), width: `${(Math.abs((o.volatility || 0) - (w.volatility || 0)) / max) * 100}%`, background: 'rgba(148,163,184,0.35)' }} />
        <span className="absolute top-1/2 h-3 w-3 -translate-x-1/2 -translate-y-1/2 rounded-full" style={{ left: pos(w.volatility), background: theme.positive.base }} title={`With sleeves ${w.volatility}%`} />
        <span className="absolute top-1/2 h-3 w-3 -translate-x-1/2 -translate-y-1/2 rounded-full" style={{ left: pos(o.volatility), background: theme.negative.base }} title={`Without sleeves ${o.volatility}%`} />
      </div>
      <div className="mt-1 flex flex-wrap items-center gap-x-4 gap-y-1 text-[0.65rem] text-[#94A3B8]">
        <span className="flex items-center gap-1.5"><span className="inline-block h-2 w-2 rounded-full" style={{ background: theme.positive.base }} /> with sleeves {w.volatility}%</span>
        <span className="flex items-center gap-1.5"><span className="inline-block h-2 w-2 rounded-full" style={{ background: theme.negative.base }} /> without {o.volatility}%</span>
        <span className="text-[#8A9CB5]">CVaR {w.cvar_95}% vs {o.cvar_95}%</span>
      </div>
      <p className="mt-1 text-[0.65rem] text-[#8A9CB5]">{hedge.note}</p>
    </div>
  )
}

/* ── Policy scorecard ─────────────────────────────────────────────────────── */
export function PolicyScorecard({ policy }) {
  if (!policy?.sleeves?.length) {
    return <Unavailable what="Policy scorecard" why="No sleeve targets were stored for this session." />
  }
  return (
    <div>
      <table className="w-full border-collapse text-[0.7rem]" aria-label="Allocation policy scorecard: target versus realised per sleeve">
        <thead>
          <tr>
            <th className="px-2 py-1 text-left font-semibold text-[#8A9CB5]">Sleeve</th>
            <th className="px-2 py-1 text-right font-semibold text-[#8A9CB5]">Target</th>
            <th className="px-2 py-1 text-right font-semibold text-[#8A9CB5]">Realised</th>
            <th className="px-2 py-1 text-right font-semibold text-[#8A9CB5]">Δ</th>
          </tr>
        </thead>
        <tbody>
          {policy.sleeves.map((s) => (
            <tr key={s.sleeve}>
              <td className="px-2 py-1">
                <span className="mr-1.5 inline-block h-2 w-2 rounded-sm align-middle" style={{ background: sleeveColor(s.sleeve) }} />
                <span className="align-middle text-[#CBD2DC]">{s.label || sleeveLabel(s.sleeve)}</span>
              </td>
              <td className="num px-2 py-1 text-right text-[#94A3B8]">{(s.target * 100).toFixed(0)}%</td>
              <td className="num px-2 py-1 text-right text-[#E5E7EB]">{(s.realised * 100).toFixed(0)}%</td>
              <td className="num px-2 py-1 text-right" style={{ color: Math.abs(s.delta) < 0.02 ? theme.text.muted : s.delta > 0 ? theme.positive.base : theme.negative.base }}>
                {s.delta > 0 ? '+' : ''}{(s.delta * 100).toFixed(0)}pp
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {policy.notes?.length > 0 && (
        <ul className="mt-2 space-y-0.5">
          {policy.notes.map((n) => (
            <li key={n} className="text-[0.65rem] text-[#C9B473]">• {n}</li>
          ))}
        </ul>
      )}
      <p className="mt-1.5 text-[0.65rem] text-[#8A9CB5]">
        Policy {policy.policy_version} · the realised share is after caps; a gap is the cap doing its job, not an error.
      </p>
    </div>
  )
}


