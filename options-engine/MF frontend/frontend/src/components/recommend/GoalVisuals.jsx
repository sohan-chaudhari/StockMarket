import { theme } from '../../lib/theme'
import { withAlpha } from '../viz'
import { formatINR } from '../../lib/format'
import {
  AreaChart, Area, Line, XAxis, YAxis, CartesianGrid, Tooltip, ReferenceLine, ResponsiveContainer,
} from 'recharts'
import { axisTick } from '../viz'

/**
 * Goal-facing visuals + transparency blocks for the Recommendations page.
 *
 *  - goal progress  → bullet graph (actual vs target, with the outcome range)
 *  - probability    → waffle / frequency framing (Wilke ch.16: relative
 *                     frequencies of discrete objects are judged far better than
 *                     a single bar, and it reduces deterministic misreading)
 *  - action plan    → dated, cost-aware next steps
 *  - assumptions    → what the numbers assume + the audit footer + the SEBI
 *                     mandated disclaimer
 */

export function GoalBullet({ goal }) {
  const fan = goal?.terminal_percentiles || {}
  const target = goal?.target_amount ?? null
  const p10 = fan['10']
  const p50 = fan['50']
  const p90 = fan['90']
  if (p50 == null && target == null) return null
  const max = Math.max(p90 ?? 0, target ?? 0, p50 ?? 0, 1)
  const pos = (v) => `${(Math.max(0, v) / max) * 100}%`

  return (
    <div>
      <div className="relative h-12" role="img" aria-label={`Projected corpus ${formatINR(p50, 0)} against a target of ${target ? formatINR(target, 0) : 'not set'}`}>
        <div className="absolute left-0 right-0 top-1/2 h-2 -translate-y-1/2 rounded" style={{ background: 'rgba(148,163,184,0.10)' }} />
        {p10 != null && p90 != null && (
          <div
            className="absolute top-1/2 h-2 -translate-y-1/2 rounded"
            style={{ left: pos(p10), width: `${Math.max(((p90 - p10) / max) * 100, 0.5)}%`, background: 'rgba(74,127,179,0.25)' }}
            title={`P10–P90 ${formatINR(p10, 0)} – ${formatINR(p90, 0)}`}
          />
        )}
        {p50 != null && (
          <div className="absolute top-1/2 h-4 w-0.5 -translate-x-1/2 -translate-y-1/2" style={{ left: pos(p50), background: theme.accent.light }} title={`median ${formatINR(p50, 0)}`} />
        )}
        {target != null && (
          <div className="absolute top-2 bottom-2 w-0.5 -translate-x-1/2" style={{ left: pos(target), background: theme.positive.base }} title={`target ${formatINR(target, 0)}`} />
        )}
      </div>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[0.65rem] text-[#94A3B8]">
        <span className="flex items-center gap-1.5"><span className="inline-block h-2.5 w-0.5" style={{ background: theme.positive.base }} /> target {target ? formatINR(target, 0) : '—'}</span>
        <span className="flex items-center gap-1.5"><span className="inline-block h-2.5 w-0.5" style={{ background: theme.accent.light }} /> median {p50 != null ? formatINR(p50, 0) : '—'}</span>
        {p10 != null && p90 != null && <span className="text-[#8A9CB5]">10% of simulations ended below {formatINR(p10, 0)}</span>}
      </div>
    </div>
  )
}

/**
 * FundedStatus — the honest replacement for a single "probability of success".
 * Probability is binary and ignores *how far* short the goal falls (CFA
 * Institute / DCIIA), so we show the **funded share** (median corpus ÷ target),
 * an on/off-track chip, and the rupees of the shortfall.
 */
export function FundedStatus({ goal }) {
  const fan = goal?.terminal_percentiles || {}
  const target = goal?.target_amount ?? null
  const median = fan['50'] ?? null
  const funded = goal?.funded_pct != null
    ? goal.funded_pct
    : (target && median != null ? median / target : null)
  if (funded == null) return null

  const pct = Math.max(0, Math.min(2, funded))
  const onTrack = funded >= 0.95
  const color = onTrack ? theme.positive.base : funded >= 0.75 ? theme.warning.base : theme.negative.base
  const prob = goal?.prob_of_success != null ? Math.round(goal.prob_of_success * 100) : null
  const shortfall = target != null && median != null ? Math.max(0, target - median) : null

  return (
    <div>
      <div className="mb-1.5 flex flex-wrap items-baseline justify-between gap-2">
        <span className="text-[0.7rem] text-[#94A3B8]">Funded status — median outcome vs target</span>
        <span className="flex items-center gap-2">
          <span className="num text-[0.95rem] font-bold" style={{ color }}>{Math.round(pct * 100)}%</span>
          <span
            className="rounded px-1.5 py-0.5 text-[0.6rem] font-semibold uppercase tracking-wide"
            style={{ background: 'rgba(255,255,255,0.05)', color }}
          >
            {onTrack ? 'on track' : funded >= 0.75 ? 'slightly short' : 'off track'}
          </span>
        </span>
      </div>
      <div className="relative h-3 overflow-hidden rounded" style={{ background: 'rgba(148,163,184,0.12)' }} role="img" aria-label={`Funded status ${Math.round(pct * 100)}% of the target from the median path`}>
        <span className="block h-full rounded" style={{ width: `${Math.min(pct * 100, 100)}%`, background: color }} />
        <span className="absolute inset-y-0 w-px" style={{ left: '100%', background: 'rgba(148,163,184,0.4)' }} />
      </div>
      <div className="mt-1.5 flex flex-wrap items-center gap-x-4 gap-y-1 text-[0.65rem] text-[#94A3B8]">
        <span>target {target != null ? formatINR(target, 0) : '—'}</span>
        <span>median {median != null ? formatINR(median, 0) : '—'}</span>
        {prob != null && <span className="text-[#8A9CB5]">{prob}% of simulated paths reached the target</span>}
      </div>
      {shortfall != null && shortfall > 0 && (
        <p className="mt-1.5 text-[0.65rem] text-[#C9B473]">
          The median path is about {formatINR(shortfall, 0)} short of the target — raise the SIP, extend the horizon,
          or lower the target; the mix will not be pushed past the risk band to close it.
        </p>
      )}
    </div>
  )
}

/**
 * CorpusFan — the projected corpus over time as a percentile fan (P10–P90 outer,
 * P25–P75 inner, median line). The convention for goal projection (T. Rowe Price /
 * Vanguard / MSCI), and far more informative than a single number.
 */
export function CorpusFan({ fanSeries = [], target = null, height = 220 }) {
  if (!fanSeries?.length) return null
  const data = fanSeries.map((p) => ({
    year: p.year,
    p10: p.p10, p25: p.p25, p50: p.p50, p75: p.p75, p90: p.p90,
    band: Math.max(0, (p.p90 ?? 0) - (p.p10 ?? 0)),
    inner: Math.max(0, (p.p75 ?? 0) - (p.p25 ?? 0)),
  }))
  const max = Math.max(...data.map((d) => d.p90 ?? 0), target ?? 0) * 1.05

  return (
    <div role="img" aria-label="Projected corpus over time as a percentile fan">
      <div style={{ height }}>
        <ResponsiveContainer width="100%" height="100%">
          <AreaChart data={data} margin={{ top: 8, right: 16, bottom: 18, left: 4 }}>
            <defs>
              <linearGradient id="fanOuter" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor={theme.accent.base} stopOpacity={0.22} />
                <stop offset="100%" stopColor={theme.accent.base} stopOpacity={0.04} />
              </linearGradient>
            </defs>
            <CartesianGrid stroke="rgba(148,163,184,0.06)" />
            <XAxis dataKey="year" tick={axisTick} axisLine={false} tickLine={false} tickFormatter={(v) => `${v}y`} />
            <YAxis domain={[0, max]} tick={axisTick} axisLine={false} tickLine={false} width={54} tickFormatter={(v) => formatINR(v, 0)} />
            <Tooltip formatter={(v) => formatINR(v, 0)} />
            <Area type="monotone" dataKey="p10" stackId="o" stroke="none" fill="transparent" isAnimationActive={false} />
            <Area type="monotone" dataKey="band" stackId="o" stroke={theme.accent.base} strokeOpacity={0.4} fill="url(#fanOuter)" isAnimationActive={false} name="P10–P90" />
            <Area type="monotone" dataKey="p25" stackId="i" stroke="none" fill="transparent" isAnimationActive={false} />
            <Area type="monotone" dataKey="inner" stackId="i" stroke={theme.accent.light} strokeOpacity={0.5} fill={withAlpha(theme.accent.light, 0.18)} isAnimationActive={false} name="P25–P75" />
            <Line type="monotone" dataKey="p50" stroke={theme.positive.base} strokeWidth={2} dot={false} isAnimationActive={false} name="median" />
            {target != null && (
              <ReferenceLine y={target} stroke={theme.warning.base} strokeDasharray="4 3" label={{ value: 'target', fill: theme.warning.base, fontSize: 10, position: 'insideTopRight' }} />
            )}
          </AreaChart>
        </ResponsiveContainer>
      </div>
      <p className="mt-1 text-[0.65rem] text-[#8A9CB5]">
        Outer band = P10–P90, inner = P25–P75, line = median. Estimated from the stated return/volatility — not a forecast.
      </p>
    </div>
  )
}

export function ActionPlan({ allocation, funds = [], goal = {} }) {
  const costs = allocation?.costs || {}
  const sip = goal?.monthly_sip
  const horizon = goal?.horizon_years
  const actions = []

  if (sip) {
    actions.push({
      when: 'Start',
      what: `Begin a monthly SIP of ${formatINR(sip, 0)} across the ${funds.length} funds in the stated weights`,
    })
  }
  if (costs.net_return != null) {
    actions.push({
      when: 'Ongoing',
      what: `Net-of-cost planning return ${(costs.net_return * 100).toFixed(2)}% after a ${costs.ter_drag != null ? (costs.ter_drag * 100).toFixed(2) : '—'}% expense drag`,
    })
  }
  actions.push({
    when: horizon && horizon <= 3 ? 'Quarterly' : 'Half-yearly',
    what: 'Review; rebalance only when a sleeve drifts more than 5 percentage points from target',
  })
  if (costs.lock_in_years) {
    actions.push({ when: `Lock-in ${costs.lock_in_years}y`, what: 'ELSS units are locked in — plan withdrawals around the lock-in, not the market' })
  }
  if (costs.tax_note) {
    actions.push({ when: 'Tax', what: costs.tax_note })
  }

  return (
    <ol className="space-y-1.5">
      {actions.map((a) => (
        <li key={a.what} className="flex items-baseline gap-2 text-[0.75rem]">
          <span className="w-[92px] shrink-0 text-[0.65rem] font-semibold uppercase tracking-wide text-[#8A9CB5]">{a.when}</span>
          <span className="text-[#CBD2DC]">{a.what}</span>
        </li>
      ))}
    </ol>
  )
}

export function AssumptionsBlock({ allocation, session, funds = [] }) {
  const p = allocation?.personalisation || {}
  const costs = allocation?.costs || {}
  const rows = [
    { k: 'Risk band', v: p.band ? `${p.band} (tolerance ${p.tolerance}/10, capacity ${p.capacity}/10)` : '—' },
    { k: 'Planning return', v: p.planning_return != null ? `${(p.planning_return * 100).toFixed(1)}% a year (assumption, not a forecast)` : '—' },
    { k: 'Required CAGR', v: p.required_cagr_used != null ? `${(p.required_cagr_used * 100).toFixed(2)}% (solved from the goal)` : '—' },
    { k: 'Expected return (historical)', v: allocation?.expected_return != null ? `${allocation.expected_return}%` : '—' },
    { k: 'Expected volatility', v: allocation?.expected_volatility != null ? `${allocation.expected_volatility}%` : '—' },
    { k: 'CVaR 95% (monthly tail)', v: allocation?.cvar_95 != null ? `${allocation.cvar_95}%` : '—' },
    { k: 'Net return after cost', v: costs.net_return != null ? `${(costs.net_return * 100).toFixed(2)}%` : '—' },
    { k: 'Funds / sleeves', v: `${funds.length} funds · ${(allocation?.policy?.sleeves || []).filter((s) => s.realised > 0).length} sleeves` },
    { k: 'Quality tier as of', v: session?.quality?.tier_as_of || '—' },
    { k: 'Engine versions', v: [session?.scoring_engine_version, session?.quality?.tier_engine_version].filter(Boolean).join(' · ') || '—' },
    {
      k: 'Model versions',
      v: session?.model_versions
        ? Object.entries(session.model_versions).filter(([, x]) => x).map(([k, x]) => `${k} ${x}`).join(' · ')
        : '—',
    },
    { k: 'Input identity', v: session?.inputs_hash ? session.inputs_hash.slice(0, 12) : '—' },
    { k: 'Session', v: session?.session_id ? `#${session.session_id}` : '—' },
  ]

  return (
    <div>
      <dl className="grid grid-cols-1 gap-x-6 gap-y-1 sm:grid-cols-2">
        {rows.map((r) => (
          <div key={r.k} className="flex items-baseline justify-between gap-3 border-b border-[rgba(148,163,184,0.07)] py-1">
            <dt className="text-[0.65rem] text-[#8A9CB5]">{r.k}</dt>
            <dd className="text-right text-[0.7rem] text-[#CBD2DC]">{r.v}</dd>
          </div>
        ))}
      </dl>
      <p className="mt-2 text-[0.65rem] text-[#8A9CB5]">
        Expected returns and volatilities are <strong>estimates</strong> from stored history and carry material
        estimation error; probabilities come from a Monte-Carlo simulation under the stated assumptions and are
        not forecasts. The quality tier is a category-relative risk screen — not a SEBI rating.
      </p>
      <p className="mt-2 text-[0.65rem] font-medium text-[#94A3B8]">
        Mutual Fund investments are subject to market risks, read all scheme related documents carefully.
      </p>
    </div>
  )
}
