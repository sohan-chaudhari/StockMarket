import { Fragment, useMemo } from 'react'
import { useQuery } from '@tanstack/react-query'
import { ArrowRight } from '../components/icons'
import { Link, useNavigate } from 'react-router-dom'
import {
  PieChart, Pie, Cell, Tooltip, ResponsiveContainer, Legend,
  RadarChart, PolarGrid, PolarAngleAxis, Radar,
} from 'recharts'
import { getPortfolioAnalytics, getPortfolioAttribution, getCategoryCorrelation } from '../api/portfolio'
import { getRebalanceSuggestions } from '../api/monitoring'
import Layout from '../components/Layout'
import { Panel, Button, Badge, MetricCard, SkeletonLoader, EmptyState } from '../components/ui'
import PageSkeleton from '../components/ui/PageSkeleton'
import userMessage from '../lib/apiError'
import { HealthRing, ReturnWaterfall, RankedLollipop, CorrelationMatrix, PortfolioTreemap } from '../components/viz'
import { deriveAction } from '../components/analytics/actionShared'
import { theme } from '../lib/theme'
import { toNum, clamp } from '../lib/format'

const RISK_VARIANT = {
  CONSERVATIVE: 'blue',
  MODERATE: 'amber',
  AGGRESSIVE: 'red',
}

function fmt(v, decimals = 2) {
  if (v == null) return '—'
  return Number(v).toFixed(decimals)
}

function pct(v, decimals = 1) {
  if (v == null) return '—'
  return `${(Number(v) * 100).toFixed(decimals)}%`
}

function pointsPct(v, decimals = 2) {
  // For metrics already expressed on a percentage scale (e.g. TER).
  if (v == null) return '—'
  return `${Number(v).toFixed(decimals)}%`
}

function scoreColor(score) {
  if (score == null) return 'default'
  if (score >= 70) return 'green'
  if (score >= 50) return 'amber'
  return 'red'
}

function dimColor(score) {
  if (score == null) return theme.text.muted
  if (score >= 75) return theme.positive.base
  if (score >= 50) return theme.warning.base
  return theme.negative.base
}

function financialYearLabel(d = new Date()) {
  const y = d.getFullYear()
  const start = d.getMonth() >= 3 ? y : y - 1
  return `FY ${start}-${String((start + 1) % 100).padStart(2, '0')}`
}

// ── Portfolio Health ───────────────────────────────────────────────────────────
// Deterministic rubric over the /portfolio/analytics payload. No new model, no
// fetching, no fabrication: a dimension is null (excluded from the weighted
// average) when its inputs are absent, and the UI says so.

const HEALTH_WEIGHTS = {
  Performance: 0.25,
  Risk: 0.20,
  Quality: 0.20,
  Concentration: 0.20,
  Cost: 0.15,
}

const HEALTH_RECO = {
  Performance: 'Review the largest weights — replace persistent bottom-quartile funds with same-category alternatives.',
  Risk: 'Trim the most volatile holdings or add a lower-volatility / debt sleeve to align with your risk score.',
  Quality: 'Shift weight toward higher composite-scored funds; the quality mix is dragging the portfolio.',
  Concentration: 'Reduce the top position and spread across more categories / AMCs to lift effective diversification.',
  Cost: 'Prefer direct plans and low-cost index funds; the blended expense ratio is above optimal.',
}

function computeHealth(analytics) {
  const wm = analytics?.weighted_metrics ?? {}
  const div = analytics?.diversification ?? {}
  const q = analytics?.quality_distribution ?? {}
  const funds = analytics?.funds ?? []

  const dims = []

  // Performance
  {
    const cagr = toNum(wm.cagr_3y)
    const sharpe = toNum(wm.sharpe_3y)
    const rc = toNum(wm.rolling_consistency)
    const issues = []
    const positives = []
    let score = null
    if (cagr != null || sharpe != null || rc != null) {
      score = 50
      if (cagr != null) {
        if (cagr >= 0.15) { score += 25; positives.push(`Strong 3Y CAGR of ${pct(cagr)}`) }
        else if (cagr >= 0.10) { score += 15; positives.push(`Solid 3Y CAGR of ${pct(cagr)}`) }
        else if (cagr >= 0.05) { score += 5 }
        else if (cagr < 0) { score -= 20; issues.push(`Negative 3Y CAGR of ${pct(cagr)}`) }
        else { issues.push(`Modest 3Y CAGR of ${pct(cagr)}`) }
      }
      if (sharpe != null) {
        if (sharpe >= 1) { score += 15; positives.push(`Good risk-adjusted return (Sharpe ${fmt(sharpe)})`) }
        else if (sharpe >= 0.5) { score += 8 }
        else if (sharpe < 0) { score -= 15; issues.push(`Negative Sharpe (${fmt(sharpe)}) — returns below cash`) }
        else { issues.push(`Weak Sharpe (${fmt(sharpe)})`) }
      }
      if (rc != null) {
        if (rc >= 0.75) { score += 10; positives.push(`Consistent rolling returns (${pct(rc)})`) }
        else if (rc >= 0.6) { score += 5 }
        else if (rc < 0.5) { score -= 10; issues.push(`Inconsistent rolling returns (${pct(rc)})`) }
      }
    }
    dims.push({ key: 'Performance', label: 'Performance', weight: HEALTH_WEIGHTS.Performance, score: score == null ? null : clamp(score, 0, 100), issues, positives })
  }

  // Risk
  {
    const vol = toNum(wm.volatility_3y)
    const mdd = toNum(wm.max_drawdown)
    const sortino = toNum(wm.sortino_3y)
    const issues = []
    const positives = []
    let score = null
    if (vol != null || mdd != null || sortino != null) {
      score = 70
      if (vol != null) {
        if (vol <= 0.10) { score += 15; positives.push(`Low volatility (${pct(vol)})`) }
        else if (vol <= 0.15) { score += 5 }
        else if (vol > 0.25) { score -= 30; issues.push(`High volatility (${pct(vol)})`) }
        else if (vol > 0.20) { score -= 20; issues.push(`Elevated volatility (${pct(vol)})`) }
      }
      if (mdd != null) {
        const a = Math.abs(mdd)
        if (a <= 0.15) { score += 10; positives.push(`Shallow peak-to-trough drawdown (${pct(a)})`) }
        else if (a > 0.45) { score -= 35; issues.push(`Severe historical drawdown (${pct(a)})`) }
        else if (a > 0.35) { score -= 25; issues.push(`Large historical drawdown (${pct(a)})`) }
      }
      if (sortino != null) {
        if (sortino >= 1.5) { score += 10; positives.push(`Strong downside protection (Sortino ${fmt(sortino)})`) }
        else if (sortino >= 0.8) { score += 5 }
        else if (sortino < 0.3) { score -= 10; issues.push(`Weak downside protection (Sortino ${fmt(sortino)})`) }
      }
    }
    dims.push({ key: 'Risk', label: 'Risk', weight: HEALTH_WEIGHTS.Risk, score: score == null ? null : clamp(score, 0, 100), issues, positives })
  }

  // Quality
  {
    const comp = toNum(wm.composite_score)
    const high = toNum(q.high_weight)
    const med = toNum(q.medium_weight)
    const low = toNum(q.low_weight)
    const issues = []
    const positives = []
    let score = null
    if (comp != null || high != null || med != null || low != null) {
      const mix = (high ?? 0) * 100 + (med ?? 0) * 60 + (low ?? 0) * 25
      score = comp != null && high != null ? 0.6 * comp + 0.4 * mix : (comp ?? mix)
      if (high != null && high >= 0.6) positives.push(`${pct(high)} of weight in high-quality (score ≥ 70) funds`)
      if (low != null && low >= 0.25) issues.push(`${pct(low)} of weight sits in low-quality (score < 50) funds`)
      else if (low != null && low >= 0.1) issues.push(`${pct(low)} of weight sits in low-quality funds`)
      if (comp != null && comp < 50) issues.push(`Blended composite score ${fmt(comp, 1)}/100 is below the quality line`)
      if (comp != null && comp >= 70) positives.push(`Blended composite score ${fmt(comp, 1)}/100 is strong`)
    }
    dims.push({ key: 'Quality', label: 'Quality', weight: HEALTH_WEIGHTS.Quality, score: score == null ? null : clamp(score, 0, 100), issues, positives })
  }

  // Concentration
  {
    const eff = toNum(div.effective_n)
    const n = analytics?.n_funds
    const maxFund = funds.length ? Math.max(...funds.map(f => toNum(f.weight) ?? 0)) : null
    const catVals = Object.values(analytics?.category_exposure ?? {})
    const maxCat = catVals.length ? Math.max(...catVals) : null
    const issues = []
    const positives = []
    let score = 100
    if (n != null && n < 3) { score -= 25; issues.push(`Only ${n} fund(s) — under-diversified`) }
    else if (n != null && n > 12) { score -= 10; issues.push(`${n} funds is excessive — consider consolidating`) }
    if (eff != null) {
      if (eff < 2) { score -= 30; issues.push(`Effective N ${eff.toFixed(1)} — a single fund dominates`) }
      else if (eff < 3) { score -= 18; issues.push(`Effective N ${eff.toFixed(1)} — concentrated`) }
      else if (eff < 5) { score -= 8 }
      else positives.push(`Effective diversification (N_eff ${eff.toFixed(1)})`)
    }
    if (maxFund != null) {
      if (maxFund > 0.5) { score -= 25; issues.push(`Top fund is ${pct(maxFund)} of the portfolio`) }
      else if (maxFund > 0.35) { score -= 12; issues.push(`Top fund is ${pct(maxFund)} — elevated single-name weight`) }
      else if (maxFund > 0.25) { score -= 5 }
    }
    if (maxCat != null) {
      if (maxCat > 0.6) { score -= 15; issues.push(`Top category is ${pct(maxCat)} of the portfolio`) }
      else if (maxCat > 0.45) { score -= 8; issues.push(`Top category is ${pct(maxCat)}`) }
      else positives.push('Well spread across categories')
    }
    const val = score === 100 && n == null && eff == null && maxFund == null ? null : clamp(score, 0, 100)
    dims.push({ key: 'Concentration', label: 'Concentration', weight: HEALTH_WEIGHTS.Concentration, score: val, issues, positives })
  }

  // Cost
  {
    const ter = toNum(wm.ter_percent)
    const issues = []
    const positives = []
    let score = null
    if (ter != null) {
      if (ter < 0.8) { score = 90; positives.push(`Low blended TER ${pointsPct(ter)}`) }
      else if (ter < 1.2) { score = 75; positives.push(`Fair blended TER ${pointsPct(ter)}`) }
      else if (ter < 1.8) { score = 55; issues.push(`Blended TER ${pointsPct(ter)} is above optimal`) }
      else { score = 30; issues.push(`High blended TER ${pointsPct(ter)} — a meaningful drag`) }
    } else {
      issues.push('Expense-ratio data unavailable for the held funds')
    }
    dims.push({ key: 'Cost', label: 'Cost', weight: HEALTH_WEIGHTS.Cost, score, issues, positives })
  }

  const available = dims.filter(d => d.score != null)
  const totalW = available.reduce((s, d) => s + d.weight, 0)
  const overall = totalW > 0
    ? clamp(available.reduce((s, d) => s + d.score * d.weight, 0) / totalW, 0, 100)
    : null

  return { overall, dimensions: dims, grade: overall == null ? 'Unavailable' : overall >= 80 ? 'Excellent' : overall >= 65 ? 'Good' : overall >= 50 ? 'Fair' : 'Poor' }
}

function healthActions(health) {
  const recs = health.dimensions
    .filter(d => d.score != null && d.score < 70)
    .sort((a, b) => a.score - b.score)
    .map(d => ({ dim: d.label, text: HEALTH_RECO[d.key] }))
  if (recs.length === 0) {
    recs.push({ dim: 'Portfolio', text: 'Portfolio is healthy on every measurable dimension — review annually or after large market moves.' })
  }
  return recs.slice(0, 4)
}

// ── Small building blocks ────────────────────────────────────────────────────

function ConcCard({ label, value, sub, available = true, availableHint }) {
  return (
    <div className="rounded-lg border border-[rgba(255,255,255,0.08)] bg-transparent p-4">
      <div className="text-[11px] font-medium uppercase tracking-wider text-[#8A9CB5] mb-1.5">{label}</div>
      {available ? (
        <>
          <div className="font-mono text-xl font-bold tabular-nums text-[#E5E7EB]">{value}</div>
          {sub ? <div className="mt-1 text-[10px] text-[#94A3B8]">{sub}</div> : null}
        </>
      ) : (
        <>
          <div className="font-mono text-xl font-bold text-[#8A9CB5]">—</div>
          <div className="mt-1 text-[10px] text-[#8A9CB5]">Data unavailable</div>
          {availableHint ? <div className="mt-0.5 text-[10px] text-[#8A9CB5]">{availableHint}</div> : null}
        </>
      )}
    </div>
  )
}

function HealthPanel({ health }) {
  const actions = healthActions(health)
  return (
    <Panel title="Portfolio Health" subtitle="Deterministic 0–100 score from the analytics payload · 5 sub-dimensions">
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-[220px_1fr]">
        <div className="flex flex-col items-center justify-center">
          <HealthRing value={health.overall} label="Portfolio Health" sublabel={health.grade} />
        </div>
        <div className="flex flex-col gap-2.5">
          {health.dimensions.map((d) => (
            <div key={d.key} className="flex items-center gap-3">
              <span className="w-28 shrink-0 text-[11px] text-[#94A3B8]">{d.label}</span>
              <div className="h-1.5 flex-1 overflow-hidden rounded bg-[rgba(255,255,255,0.06)]">
                <div
                  className="h-full rounded"
                  style={{ width: d.score == null ? '0%' : `${d.score}%`, background: dimColor(d.score) }}
                />
              </div>
              <span className="w-12 shrink-0 text-right font-mono text-[11px] font-semibold tabular-nums" style={{ color: dimColor(d.score) }}>
                {d.score == null ? 'n/a' : Math.round(d.score)}
              </span>
            </div>
          ))}
          <p className="mt-1 text-[10px] text-[#8A9CB5]">
            Weighted: Performance 25% · Risk 20% · Quality 20% · Concentration 20% · Cost 15%.
            Dimensions without data are excluded and labelled n/a.
          </p>
        </div>
      </div>

      <div className="mt-5 grid grid-cols-1 gap-4 md:grid-cols-3">
        <div>
          <div className="mb-2 text-[11px] font-semibold uppercase tracking-wider text-[#5CD68A]">What&apos;s working</div>
          <ul className="flex flex-col gap-1.5">
            {health.dimensions.flatMap(d => d.positives).slice(0, 5).map((t, i) => (
              <li key={i} className="flex gap-2 text-[11px] leading-snug text-[#94A3B8]">
                <span className="text-[#5CD68A]">+</span>{t}
              </li>
            ))}
            {health.dimensions.every(d => d.positives.length === 0) && (
              <li className="text-[11px] text-[#8A9CB5]">No clear strengths detected.</li>
            )}
          </ul>
        </div>
        <div>
          <div className="mb-2 text-[11px] font-semibold uppercase tracking-wider text-[#E89191]">What&apos;s not</div>
          <ul className="flex flex-col gap-1.5">
            {health.dimensions.flatMap(d => d.issues).slice(0, 5).map((t, i) => (
              <li key={i} className="flex gap-2 text-[11px] leading-snug text-[#94A3B8]">
                <span className="text-[#E89191]">–</span>{t}
              </li>
            ))}
            {health.dimensions.every(d => d.issues.length === 0) && (
              <li className="text-[11px] text-[#8A9CB5]">No material weaknesses detected.</li>
            )}
          </ul>
        </div>
        <div>
          <div className="mb-2 text-[11px] font-semibold uppercase tracking-wider text-[#7BA8D0]">What to do</div>
          <ul className="flex flex-col gap-1.5">
            {actions.map((r, i) => (
              <li key={i} className="text-[11px] leading-snug text-[#94A3B8]">
                <span className="font-semibold text-[#CBD2DC]">{r.dim}:</span> {r.text}
              </li>
            ))}
          </ul>
        </div>
      </div>
    </Panel>
  )
}

function CategoryPieChart({ exposure }) {
  const entries = Object.entries(exposure || {})
  if (!entries.length) {
    return (
      <Panel title="Category Allocation">
        <EmptyState title="No category exposure" reason="The latest session has no category weights." />
      </Panel>
    )
  }
  const data = entries.map(([category, weight]) => ({
    name: category.replace(' Fund', ''),
    value: parseFloat((weight * 100).toFixed(1)),
  }))
  return (
    <Panel title="Category Allocation">
      <div role="img" aria-label="Category allocation donut chart by portfolio weight">
        <ResponsiveContainer width="100%" height={240}>
          <PieChart>
            <Pie data={data} cx="50%" cy="50%" innerRadius={60} outerRadius={90} paddingAngle={2} dataKey="value">
              {data.map((_, i) => <Cell key={i} fill={theme.chartPalette[i % theme.chartPalette.length]} />)}
            </Pie>
            <Tooltip formatter={v => `${v}%`} />
            <Legend
              formatter={(value) => <span style={{ fontSize: '0.7rem', color: theme.text.secondary }}>{value}</span>}
            />
          </PieChart>
        </ResponsiveContainer>
      </div>
    </Panel>
  )
}

function MetricsRadar({ metrics }) {
  if (!metrics) return null
  const dims = [
    { key: 'cagr_3y', label: 'CAGR 3Y', scale: 0.30 },
    { key: 'sharpe_3y', label: 'Sharpe', scale: 3 },
    { key: 'rolling_consistency', label: 'Consistency', scale: 1 },
    { key: 'alpha_3y', label: 'Alpha', scale: 0.10 },
    { key: 'sortino_3y', label: 'Sortino', scale: 3 },
  ]
  const data = dims.map(d => ({
    subject: d.label,
    value: Math.min(100, Math.max(0, metrics[d.key] != null ? (metrics[d.key] / d.scale) * 100 : 0)),
  }))
  return (
    <Panel title="Portfolio Quality Radar">
      <div role="img" aria-label="Portfolio quality radar across CAGR, Sharpe, consistency, alpha and Sortino">
        <ResponsiveContainer width="100%" height={220}>
          <RadarChart data={data}>
            <PolarGrid stroke="rgba(255,255,255,0.06)" />
            <PolarAngleAxis dataKey="subject" tick={{ fontSize: 11, fill: theme.text.secondary }} />
            <Radar name="Portfolio" dataKey="value" stroke={theme.accent.base} fill={theme.accent.base} fillOpacity={0.15} />
            <Tooltip formatter={v => `${v.toFixed(0)}/100`} />
          </RadarChart>
        </ResponsiveContainer>
      </div>
    </Panel>
  )
}

function ConcentrationPanel({ analytics, onXray }) {
  const funds = analytics.funds ?? []
  const totalW = funds.reduce((s, f) => s + (toNum(f.weight) ?? 0), 0)

  const fundGroups = {}
  for (const f of funds) {
    const w = toNum(f.weight) ?? 0
    fundGroups[f.scheme_name] = (fundGroups[f.scheme_name] ?? 0) + w
  }
  const topFund = Object.entries(fundGroups).sort((a, b) => b[1] - a[1])[0]

  const amcGroups = {}
  let amcKnown = false
  for (const f of funds) {
    if (!f.amc_name) continue
    amcKnown = true
    amcGroups[f.amc_name] = (amcGroups[f.amc_name] ?? 0) + (toNum(f.weight) ?? 0)
  }
  const topAmc = Object.entries(amcGroups).sort((a, b) => b[1] - a[1])[0]
  const amcShare = amcKnown && totalW > 0 ? topAmc[1] / totalW : null

  return (
    <Panel
      title="Concentration"
      subtitle="Single-name, fund-house, sector and top-stock exposure"
      action={<Button variant="subtle" size="sm" onClick={onXray}>Open X-ray  <ArrowRight size={14} /></Button>}
    >
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        <ConcCard
          label="Top Fund"
          value={topFund ? pct(topFund[1]) : '—'}
          sub={topFund ? topFund[0] : 'No funds'}
          available={Boolean(topFund)}
        />
        <ConcCard
          label="Top AMC"
          value={amcKnown && topAmc ? pct(amcShare) : '—'}
          sub={amcKnown && topAmc ? topAmc[0] : 'AMC mapping unavailable'}
          available={amcKnown && Boolean(topAmc)}
          availableHint="Fund rows carry no AMC"
        />
        <ConcCard
          label="Top Sector"
          value="—"
          available={false}
          availableHint="Holdings not in this payload — see X-ray"
        />
        <ConcCard
          label="Top Stock"
          value="—"
          available={false}
          availableHint="Holdings not in this payload — see X-ray"
        />
      </div>
      <p className="mt-3 text-[10px] text-[#8A9CB5]">
        Sector and single-stock concentration require holdings look-through, which this analytics payload does not carry.
        The X-ray page blends holdings where coverage exists.
      </p>
    </Panel>
  )
}

function PerformersPanel({ funds }) {
  const byWeight = funds
    .filter(f => toNum(f.weight) != null)
    .map(f => ({ id: f.scheme_id, label: f.scheme_name, value: (toNum(f.weight) ?? 0) * 100, sub: pct(f.weight) }))

  const withReturns = funds.filter(f => toNum(f.cagr_3y) != null)
  const byReturn = withReturns.map(f => ({
    id: f.scheme_id,
    label: f.scheme_name,
    value: (toNum(f.cagr_3y) ?? 0) * 100,
    sub: `weight ${pct(f.weight)}`,
  }))

  const topReturn = [...byReturn].sort((a, b) => b.value - a.value).slice(0, 5)
  const bottomReturn = [...byReturn].sort((a, b) => a.value - b.value).slice(0, 5)

  return (
    <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
      <Panel title="Largest Positions" subtitle="By portfolio weight">
        <RankedLollipop items={byWeight} valueLabel="Weight" unit="%" maxItems={8} />
      </Panel>
      <Panel title="Top / Bottom Performers" subtitle="By 3Y CAGR where available">
        {byReturn.length === 0 ? (
          <EmptyState title="Return data unavailable" reason="No held fund carries a 3Y CAGR in the session snapshot." />
        ) : (
          <div className="flex flex-col gap-5">
            <div>
              <div className="mb-1 text-[10px] font-semibold uppercase tracking-wider text-[#5CD68A]">Top 5</div>
              <RankedLollipop items={topReturn} valueLabel="3Y CAGR" unit="%" maxItems={5} sort={false} />
            </div>
            <div>
              <div className="mb-1 text-[10px] font-semibold uppercase tracking-wider text-[#E89191]">Bottom 5</div>
              <RankedLollipop items={bottomReturn} valueLabel="3Y CAGR" unit="%" maxItems={5} sort={false} />
            </div>
          </div>
        )}
      </Panel>
    </div>
  )
}

// ── Capital gains / tax posture ───────────────────────────────────────────────

function classifyTaxType(category) {
  const c = (category || '').toLowerCase()
  const debt = /(liquid|overnight|money market|ultra short|low duration|short duration|medium duration|corporate bond|credit risk|gilt|banking & psu|floater|dynamic bond|debt|income fund)/.test(c)
  const hybrid = /(hybrid|balanced|multi asset|arbitrage|equity savings)/.test(c)
  if (debt) return 'debt'
  if (hybrid) return 'hybrid'
  return 'equity'
}

function taxTreatment(type, months) {
  if (type === 'equity') {
    return months > 12
      ? { gainType: 'LTCG', rate: '12.5%', note: 'Equity LTCG above ₹1.25L / FY exemption' }
      : { gainType: 'STCG', rate: '20%', note: 'Equity held ≤ 12 months' }
  }
  if (type === 'debt') {
    return { gainType: 'Slab', rate: 'Slab', note: 'Debt units acquired ≥ 1 Apr 2023 taxed at slab' }
  }
  return { gainType: 'Verify', rate: '—', note: 'Hybrid/other — equity-oriented test depends on holding mix' }
}

function CapitalGainsPanel({ analytics }) {
  const funds = analytics.funds ?? []
  const holdingDays = toNum(analytics.holding_days)
  const months = holdingDays != null ? holdingDays / 30.44 : null
  const fy = financialYearLabel()

  const rows = funds.map(f => {
    const type = classifyTaxType(f.sebi_category)
    const treat = months != null ? taxTreatment(type, months) : { gainType: '—', rate: '—', note: 'Holding period unavailable' }
    return { ...f, type, ...treat }
  })

  const totalW = rows.reduce((s, f) => s + (toNum(f.weight) ?? 0), 0) || 1
  const buckets = { 'Equity LTCG': 0, 'Equity STCG': 0, 'Debt (slab)': 0, Other: 0 }
  for (const r of rows) {
    const w = toNum(r.weight) ?? 0
    if (r.type === 'equity') buckets[r.gainType === 'LTCG' ? 'Equity LTCG' : 'Equity STCG'] += w
    else if (r.type === 'debt') buckets['Debt (slab)'] += w
    else buckets.Other += w
  }

  return (
    <Panel
      title="Capital Gains & Tax Posture"
      subtitle={`${fy} · as of ${new Date().toLocaleDateString('en-IN')} · session ${analytics.created_at ? new Date(analytics.created_at).toLocaleDateString('en-IN') : '—'}`}
    >
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        {Object.entries(buckets).map(([k, v]) => (
          <MetricCard
            key={k}
            index={0}
            label={k}
            value={totalW > 0 ? `${((v / totalW) * 100).toFixed(1)}%` : '—'}
            changeLabel="of portfolio weight"
            color={k.includes('LTCG') ? 'green' : k.includes('STCG') ? 'amber' : k.includes('Debt') ? 'blue' : 'default'}
          />
        ))}
      </div>

      <div className="mt-4 overflow-x-auto">
        <table className="matrix-table" aria-label="Per-fund holding period and tax treatment">
          <caption className="sr-only">Per-fund holding period and tax treatment</caption>
          <thead>
            <tr>
              <th scope="col">Fund</th>
              <th scope="col">Category</th>
              <th scope="col" style={{ textAlign: 'right' }}>Weight</th>
              <th scope="col" style={{ textAlign: 'right' }}>Held</th>
              <th scope="col" style={{ textAlign: 'center' }}>Gain</th>
              <th scope="col" style={{ textAlign: 'right' }}>Rate</th>
            </tr>
          </thead>
          <tbody>
            {rows.length === 0 ? (
              <tr><td colSpan={6} className="text-center text-[#8A9CB5] py-4">No funds in session</td></tr>
            ) : rows.map(f => (
              <tr key={f.scheme_id}>
                <td><span className="text-[0.8rem] font-medium text-[#E5E7EB]">{f.scheme_name}</span></td>
                <td><span className="badge badge-default">{f.sebi_category ?? '—'}</span></td>
                <td className="text-right num">{pct(f.weight)}</td>
                <td className="text-right num">{months != null ? `${months.toFixed(1)}m` : '—'}</td>
                <td className="text-center">
                  <Badge variant={f.gainType === 'LTCG' ? 'green' : f.gainType === 'STCG' ? 'amber' : f.gainType === 'Slab' ? 'blue' : 'default'}>
                    {f.gainType}
                  </Badge>
                </td>
                <td className="text-right num">{f.rate}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="mt-2 text-[10px] leading-relaxed text-[#8A9CB5]">
        Holding period is measured from the recommendation date. Monetary gains are not shown because the session does not
        capture invested amount or purchase NAV — connect a holdings ledger for exact capital-gains figures. Tax rates are
        indicative and depend on your slab and acquisition date.
      </p>
    </Panel>
  )
}

// ── Attribution ───────────────────────────────────────────────────────────────

function AttributionPanel({ state }) {
  const d = state.data
  if (state.loading) {
    return <Panel title="Return Attribution"><SkeletonLoader lines={5} /></Panel>
  }
  if (state.error) {
    return (
      <Panel title="Return Attribution">
        <EmptyState title="Attribution unavailable" reason={state.error} />
      </Panel>
    )
  }
  if (!d || !d.effects) {
    return (
      <Panel title="Return Attribution">
        <EmptyState title="Attribution unavailable" reason="No attribution payload for this session." />
      </Panel>
    )
  }

  const e = d.effects
  const items = [
    { id: 'alloc', label: 'Allocation', value: toNum(e.allocation_pct) },
    { id: 'sel', label: 'Selection', value: toNum(e.selection_pct) },
    { id: 'inter', label: 'Interaction', value: toNum(e.interaction_pct) },
    { id: 'total', label: 'Active Return', value: toNum(e.total_explained_pct), kind: 'total' },
  ].filter(it => it.value != null)

  return (
    <Panel
      title="Return Attribution"
      subtitle={`Brinson-Hood-Beebower · ${d.start_date ?? ''} → ${d.end_date ?? ''}`}
    >
      <div className="mb-4 grid grid-cols-3 gap-3">
        <MetricCard index={0} label="Portfolio" value={d.portfolio_return_pct != null ? `${d.portfolio_return_pct}%` : '—'} color={(d.portfolio_return_pct ?? 0) >= 0 ? 'green' : 'red'} />
        <MetricCard index={1} label="Category Benchmark" value={d.benchmark_return_pct != null ? `${d.benchmark_return_pct}%` : '—'} />
        <MetricCard index={2} label="Active Return" value={d.active_return_pct != null ? `${d.active_return_pct}%` : '—'} color={(d.active_return_pct ?? 0) >= 0 ? 'green' : 'red'} />
      </div>
      <ReturnWaterfall items={items} unit="%" totalLabel="Active Return" />
      {d.interpretation ? (
        <p className="mt-3 text-[11px] leading-relaxed text-[#94A3B8]">{d.interpretation}</p>
      ) : null}
      {Array.isArray(d.categories) && d.categories.length > 0 ? (
        <div className="mt-4 overflow-x-auto">
          <table className="matrix-table" aria-label="Per-category attribution effects">
            <caption className="sr-only">Per-category attribution effects</caption>
            <thead>
              <tr>
                <th scope="col">Category</th>
                <th scope="col" style={{ textAlign: 'right' }}>Weight</th>
                <th scope="col" style={{ textAlign: 'right' }}>Alloc</th>
                <th scope="col" style={{ textAlign: 'right' }}>Select</th>
                <th scope="col" style={{ textAlign: 'right' }}>Total</th>
              </tr>
            </thead>
            <tbody>
              {d.categories.slice(0, 10).map((c) => (
                <tr key={c.category}>
                  <td><span className="text-[0.8rem] text-[#E5E7EB]">{c.category}</span></td>
                  <td className="text-right num">{c.portfolio_weight_pct?.toFixed(1)}%</td>
                  <td className="text-right num" style={{ color: (c.allocation_effect_pct ?? 0) >= 0 ? theme.positive.base : theme.negative.base }}>{c.allocation_effect_pct?.toFixed(2)}</td>
                  <td className="text-right num" style={{ color: (c.selection_effect_pct ?? 0) >= 0 ? theme.positive.base : theme.negative.base }}>{c.selection_effect_pct?.toFixed(2)}</td>
                  <td className="text-right num" style={{ color: (c.total_effect_pct ?? 0) >= 0 ? theme.positive.base : theme.negative.base }}>{c.total_effect_pct?.toFixed(2)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
    </Panel>
  )
}

// ── Correlation ───────────────────────────────────────────────────────────────

function CorrelationPanel({ state }) {
  const d = state.data
  if (state.loading) {
    return <Panel title="Category Correlation"><SkeletonLoader lines={6} /></Panel>
  }
  if (state.error) {
    return (
      <Panel title="Category Correlation">
        <EmptyState title="Correlation unavailable" reason={state.error} />
      </Panel>
    )
  }
  if (!d || !Array.isArray(d.categories) || d.categories.length < 2) {
    return (
      <Panel title="Category Correlation">
        <EmptyState title="Correlation unavailable" reason="Need at least two categories with overlapping NAV history." />
      </Panel>
    )
  }
  return (
    <Panel
      title="Category Correlation"
      subtitle={`${d.window_days != null ? `${d.window_days}d window` : 'Trailing window'} · ${d.n_observations ?? '—'} observations`}
      action={d.n_effective_factors != null ? <Badge variant="blue">N_eff {d.n_effective_factors}</Badge> : null}
    >
      <CorrelationMatrix
        categories={d.categories}
        matrix={d.correlation_matrix}
        clusters={d.cluster_assignments}
      />
      {d.interpretation ? (
        <p className="mt-3 text-[11px] leading-relaxed text-[#94A3B8]">{d.interpretation}</p>
      ) : null}
    </Panel>
  )
}

// ── Rebalancing ───────────────────────────────────────────────────────────────

function RebalancePanel({ state }) {
  const d = state.data
  if (state.loading) {
    return <Panel title="Rebalancing"><SkeletonLoader lines={4} /></Panel>
  }
  if (state.error) {
    return (
      <Panel title="Rebalancing">
        <EmptyState title="Rebalancing unavailable" reason={state.error} />
      </Panel>
    )
  }
  if (!d) {
    return (
      <Panel title="Rebalancing">
        <EmptyState title="Rebalancing unavailable" reason="No payload for this session." />
      </Panel>
    )
  }

  if (d.code === 'CURRENT_WEIGHTS_UNAVAILABLE') {
    return (
      <Panel title="Rebalancing" action={<Badge variant="amber">Weights unavailable</Badge>}>
        <EmptyState
          title="Current weights unavailable"
          reason={d.summary || 'No portfolio snapshot yet, so drift-based rebalancing cannot be computed honestly.'}
          hint="An explicit snapshot is required before drift and turnover can be measured."
        />
      </Panel>
    )
  }

  const suggestions = d.suggestions ?? []
  const urgencyVariant = d.rebalancing_urgency === 'HIGH' ? 'red' : d.rebalancing_urgency === 'MEDIUM' ? 'amber' : 'green'

  return (
    <Panel
      title="Rebalancing"
      subtitle={d.summary}
      action={<Badge variant={urgencyVariant}>{d.rebalancing_urgency ?? '—'}</Badge>}
    >
      {suggestions.length === 0 ? (
        <EmptyState title="No rebalancing required" reason="Portfolio is within all monitoring thresholds." />
      ) : (
        <div className="flex flex-col gap-3">
          {suggestions.map((s, i) => {
            const qb = s.quantitative_basis || {}
            const cost = qb.estimated_cost ?? qb.cost ?? s.estimated_cost
            const tax = qb.tax_impact ?? qb.estimated_tax ?? s.estimated_tax
            const turnover = qb.turnover_pct ?? qb.turnover ?? s.turnover_pct
            const hasEstimates = cost != null || tax != null || turnover != null
            return (
              <div key={`${s.scheme_id}-${i}`} className="rounded-lg border border-[rgba(255,255,255,0.08)] p-3.5">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <Badge variant={s.priority === 'HIGH' ? 'red' : s.priority === 'MEDIUM' ? 'amber' : 'default'}>{s.action}</Badge>
                      <span className="text-[0.85rem] font-medium text-[#E5E7EB] truncate">{s.scheme_name}</span>
                    </div>
                    <p className="mt-1.5 text-[11px] leading-relaxed text-[#94A3B8]">{s.reason}</p>
                  </div>
                  {s.priority ? <Badge variant={s.priority === 'HIGH' ? 'red' : s.priority === 'MEDIUM' ? 'amber' : 'default'}>{s.priority}</Badge> : null}
                </div>
                <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-[10px] text-[#8A9CB5]">
                  {s.current_weight != null && <span>current {(s.current_weight * 100).toFixed(1)}%</span>}
                  {s.target_weight != null && <span>target {(s.target_weight * 100).toFixed(1)}%</span>}
                  {s.suggested_weight != null && <span>suggested {(s.suggested_weight * 100).toFixed(1)}%</span>}
                  {hasEstimates ? (
                    <>
                      {cost != null && <span>est. cost {cost}</span>}
                      {tax != null && <span>est. tax {tax}</span>}
                      {turnover != null && <span>turnover {turnover}%</span>}
                    </>
                  ) : (
                    <span className="text-[#8A9CB5]">Estimated cost / tax / turnover: not provided by the engine</span>
                  )}
                </div>
                {s.replacement_scheme_name && (
                  <div className="mt-1.5 text-[10px] text-[#7BA8D0]">
                    → replace with {s.replacement_scheme_name}
                    {s.replacement_composite_score != null ? ` (score ${Number(s.replacement_composite_score).toFixed(1)})` : ''}
                  </div>
                )}
              </div>
            )
          })}
        </div>
      )}
    </Panel>
  )
}

// ── Page ──────────────────────────────────────────────────────────────────────

export default function PortfolioAnalytics({ embedded = false }) {
  const navigate = useNavigate()
  const Shell = embedded ? Fragment : Layout

  // UX-020: the analytics fetch was local state with no cache, so EVERY time this tab (or the
  // Look-through tab, which fetched the same endpoint under a different key) was opened, the whole
  // viewport blanked and the request re-ran. It is now the shared `['portfolio','analytics']` query —
  // the same key PortfolioXray uses — so the two tabs share one cached payload.
  const analyticsQuery = useQuery({
    queryKey: ['portfolio', 'analytics'],
    staleTime: 10 * 60 * 1000,
    queryFn: async () => (await getPortfolioAnalytics()).data,
  })
  const analytics = analyticsQuery.data ?? null
  const loading = analyticsQuery.isLoading
  const error = analyticsQuery.isError
    ? userMessage(analyticsQuery.error, 'Failed to load portfolio analytics')
    : ''

  // The three derived panels depend on the analytics payload (its session id and categories), so
  // they are keyed on it and enabled only once it exists.
  const sessionId = analytics?.session_id
  const corrParams = useMemo(() => {
    const cats = Object.keys(analytics?.category_exposure || {}).filter((c) => c && c !== 'Unknown')
    return cats.length ? { categories: cats.join(','), years: 3 } : {}
  }, [analytics])

  const corrQuery = useQuery({
    queryKey: ['portfolio', 'correlation', corrParams.categories || '', corrParams.years || 3],
    enabled: Boolean(analytics),
    staleTime: 10 * 60 * 1000,
    queryFn: async () => (await getCategoryCorrelation(corrParams)).data,
  })
  const attrQuery = useQuery({
    queryKey: ['portfolio', 'attribution', sessionId],
    enabled: Boolean(sessionId),
    staleTime: 10 * 60 * 1000,
    queryFn: async () => (await getPortfolioAttribution(sessionId)).data,
  })
  const rebalQuery = useQuery({
    queryKey: ['portfolio', 'rebalancing', sessionId],
    enabled: Boolean(sessionId),
    staleTime: 10 * 60 * 1000,
    queryFn: async () => (await getRebalanceSuggestions(sessionId)).data,
  })

  // The render code below predates these queries and expects `{data, loading, error}` objects —
  // adapt rather than rewrite, so the change stays reviewable.
  const corr = { data: corrQuery.data ?? null, loading: corrQuery.isLoading, error: corrQuery.isError ? userMessage(corrQuery.error, 'Correlation unavailable') : '' }
  const attr = { data: attrQuery.data ?? null, loading: attrQuery.isLoading, error: attrQuery.isError ? userMessage(attrQuery.error, 'Attribution unavailable') : '' }
  const rebal = { data: rebalQuery.data ?? null, loading: rebalQuery.isLoading, error: rebalQuery.isError ? userMessage(rebalQuery.error, 'Rebalancing unavailable') : '' }

  const wm = analytics?.weighted_metrics ?? {}
  const div = analytics?.diversification ?? {}
  // `computeHealth` is a large scoring routine; it only depends on the analytics payload, but the
  // component re-renders when the correlation / attribution / rebalancing fetches resolve — which
  // re-scored the whole book several times per page load for an identical answer.
  const health = useMemo(
    () => (analytics ? computeHealth(analytics) : null),
    [analytics],
  )

  if (loading) {
    return <PageSkeleton label="Loading portfolio analytics…" lines={6} embedded={embedded} />
  }

  return (
    <Shell>
      <div className="mb-6 flex items-start justify-between gap-4 flex-wrap">
        <div>
          <h1 className="text-[1.4rem] font-semibold text-[#E5E7EB] m-0">Portfolio Analytics</h1>
          <p className="text-[0.75rem] text-[#94A3B8] mt-1">Quantitative analysis of your recommended portfolio</p>
        </div>
        <div className="flex items-center gap-3">
          {analytics && (
            <>
              <Badge variant={RISK_VARIANT[analytics.risk_profile] || 'default'} size="md">
                {analytics.risk_profile
                  ? analytics.risk_profile.charAt(0) + analytics.risk_profile.slice(1).toLowerCase()
                  : '—'}
              </Badge>
              <span className="val-sm">Session #{analytics.session_id}</span>
            </>
          )}
          <Button variant="primary" onClick={() => navigate('/portfolio')}>
            My actual holdings <ArrowRight size={14} /></Button>
          <Button variant="ghost" onClick={() => navigate('/portfolio/xray')}>
            X-ray  <ArrowRight size={14} /></Button>
          <Button variant="ghost" onClick={() => navigate('/portfolio/history')}>
            View History  <ArrowRight size={14} /></Button>
        </div>
      </div>

      {/* Data-truth banner: this page describes the MODEL book, not what the user owns. */}
      <div
        className="rounded-lg border px-4 py-3 text-[11px] leading-relaxed"
        style={{
          color: '#7BA8D0',
          borderColor: 'rgba(74,127,179,0.25)',
          background: 'rgba(74,127,179,0.08)',
        }}
      >
        <strong style={{ color: '#E5E7EB' }}>This is the recommended model portfolio, not what you actually own.</strong>{' '}
        Every figure below is computed from your latest recommendation — the suggested funds and
        their suggested weights. For the value, gains and XIRR of the funds you <em>hold</em>,
        open{' '}
        <button
          type="button"
          onClick={() => navigate('/portfolio')}
          className="underline decoration-dotted underline-offset-2 hover:opacity-80"
          style={{ color: '#7BA8D0' }}
        >
          My Holdings
        </button>
        .
      </div>

      {error && !loading && (
        <Panel>
          <EmptyState
            title="Portfolio analytics unavailable"
            reason={error}
            hint="Generate recommendations first, then return to analytics."
          />
          <div className="flex justify-center">
            <Button variant="primary" size="md" onClick={() => navigate('/recommendations')}>
              Go to Recommendations  <ArrowRight size={14} /></Button>
          </div>
        </Panel>
      )}

      {analytics && (
        <div className="flex flex-col gap-4">
          {/* Top metrics row */}
          <div className="grid grid-cols-2 gap-4 md:grid-cols-4">
            <MetricCard
              index={0}
              label="Tier-weighted quality"
              value={analytics?.tier_quality?.weighted_tier_score != null ? Number(analytics.tier_quality.weighted_tier_score).toFixed(1) : '—'}
              suffix="/100"
              color={scoreColor(analytics?.tier_quality?.weighted_tier_score)}
            />
            <MetricCard
              index={1}
              label="3Y CAGR"
              value={pct(wm.cagr_3y)}
              color={(wm.cagr_3y ?? 0) >= 0 ? 'green' : 'red'}
            />
            <MetricCard
              index={2}
              label="Sharpe Ratio (3Y)"
              value={fmt(wm.sharpe_3y)}
              color={(wm.sharpe_3y ?? 0) >= 1 ? 'green' : (wm.sharpe_3y ?? 0) >= 0.5 ? 'amber' : 'red'}
            />
            <MetricCard
              index={3}
              label="Max Drawdown"
              value={wm.max_drawdown != null ? `${(Math.abs(wm.max_drawdown) * 100).toFixed(1)}%` : '—'}
              color="red"
            />
          </div>

          <div className="grid grid-cols-2 gap-4 md:grid-cols-4">
            <MetricCard
              index={0}
              label="Alpha (3Y)"
              value={pct(wm.alpha_3y, 2)}
              color={(wm.alpha_3y ?? 0) >= 0 ? 'green' : 'red'}
            />
            <MetricCard index={1} label="Sortino Ratio" value={fmt(wm.sortino_3y)} />
            <MetricCard
              index={2}
              label="Rolling Consistency"
              value={pct(wm.rolling_consistency)}
              color={(wm.rolling_consistency ?? 0) >= 0.7 ? 'green' : 'amber'}
            />
            <MetricCard index={3} label="Volatility (3Y)" value={pct(wm.volatility_3y)} color="amber" />
          </div>

          {/* Portfolio health */}
          {health && <HealthPanel health={health} />}

          {/* Concentration */}
          <ConcentrationPanel analytics={analytics} onXray={() => navigate('/portfolio/xray')} />

          {/* Diversification */}
          {(div.hhi != null || div.effective_n != null) && (
            <Panel title="Diversification" subtitle={div.interpretation || undefined}>
              <div className="grid grid-cols-2 gap-4 md:grid-cols-4">
                <MetricCard
                  index={0}
                  label="HHI (concentration)"
                  value={div.hhi != null ? div.hhi.toFixed(4) : '—'}
                  changeLabel={div.interpretation || 'lower = more diversified'}
                  color={div.hhi < 0.15 ? 'green' : div.hhi < 0.25 ? 'amber' : 'red'}
                />
                <MetricCard
                  index={1}
                  label="Effective N"
                  value={div.effective_n != null ? div.effective_n.toFixed(1) : '—'}
                  changeLabel="equivalent # of funds"
                  color={div.effective_n >= 5 ? 'green' : 'amber'}
                />
                <MetricCard index={2} label="Number of Funds" value={analytics.n_funds} />
                <MetricCard
                  index={3}
                  label="Top Fund Weight"
                  value={analytics.funds?.length ? `${(Math.max(...analytics.funds.map(f => f.weight)) * 100).toFixed(1)}%` : '—'}
                />
              </div>
            </Panel>
          )}

          {/* Performers */}
          {analytics.funds?.length > 0 && <PerformersPanel funds={analytics.funds} />}

          {/* Allocation map */}
          {analytics.funds?.length > 0 && (
            <Panel title="Allocation Map" subtitle="Hierarchy: category → fund · area = portfolio weight">
              <PortfolioTreemap funds={analytics.funds} />
            </Panel>
          )}

          {/* Charts */}
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
            <CategoryPieChart exposure={analytics.category_exposure} />
            <MetricsRadar metrics={analytics.weighted_metrics} />
          </div>

          {/* Attribution + correlation */}
          <AttributionPanel state={attr} />
          <CorrelationPanel state={corr} />

          {/* Rebalancing */}
          <RebalancePanel state={rebal} />

          {/* Capital gains */}
          <CapitalGainsPanel analytics={analytics} />

          {/* Fund breakdown table */}
          {analytics.funds?.length > 0 && (
            <Panel title="Fund Breakdown" bodyFlush>
              <div className="overflow-x-auto">
                <table className="matrix-table" aria-label="Portfolio fund breakdown with weights and scores">
                  <caption className="sr-only">Portfolio fund breakdown with weights and scores</caption>
                  <thead>
                    <tr>
                      <th scope="col">Fund</th>
                      <th scope="col">Category</th>
                      <th scope="col" style={{ textAlign: 'right' }}>Weight</th>
                      <th scope="col" style={{ textAlign: 'right' }}>Tier</th>
                      <th scope="col" style={{ textAlign: 'right' }}>3Y CAGR</th>
                      <th scope="col" style={{ textAlign: 'center' }}>Action</th>
                    </tr>
                  </thead>
                  <tbody>
                    {[...analytics.funds]
                      .sort((a, b) => b.weight - a.weight)
                      .map((f, i) => (
                        <tr key={f.scheme_id} className="cursor-pointer" onClick={() => navigate(`/funds/${f.scheme_code ?? f.scheme_id}`)}>
                          <td>
                            <div className="flex items-center gap-2">
                              <span
                                className="h-2 w-2 shrink-0 rounded-full"
                                style={{ background: theme.chartPalette[i % theme.chartPalette.length] }}
                              />
                              {/* A real link: keyboard-reachable and announced as a link, with the
                                  row onClick kept as a mouse convenience (scripts/a11y_scan.py). */}
                              <Link
                                to={`/funds/${f.scheme_code ?? f.scheme_id}`}
                                className="text-[0.8rem] font-medium text-[#E5E7EB] hover:underline"
                                onClick={(e) => e.stopPropagation()}
                              >
                                {f.scheme_name}
                              </Link>
                            </div>
                          </td>
                          <td>
                            <span className="badge badge-default">{f.sebi_category ?? '—'}</span>
                          </td>
                          <td className="text-right">
                            <div className="num">{(f.weight * 100).toFixed(1)}%</div>
                            <div className="ml-auto mt-1 h-[3px] w-20 overflow-hidden rounded bg-[rgba(255,255,255,0.06)]">
                              <div
                                className="h-full rounded"
                                style={{
                                  width: `${Math.min(100, f.weight * 100)}%`,
                                  background: theme.chartPalette[i % theme.chartPalette.length],
                                }}
                              />
                            </div>
                          </td>
                          <td className="text-right">
                            {f.tier_display || f.tier ? (
                              <Badge variant={f.tier_display === 'Top' ? 'green' : f.tier_display === 'Good' ? 'blue' : f.tier_display === 'Weak' ? 'red' : 'default'}>
                                {f.tier_display || f.tier}
                              </Badge>
                            ) : (
                              <span className="text-[#8A9CB5]">—</span>
                            )}
                          </td>
                          <td className="text-right num" style={{ color: (toNum(f.cagr_3y) ?? 0) >= 0 ? theme.positive.base : theme.negative.base }}>
                            {pct(f.cagr_3y)}
                          </td>
                          <td className="text-center">
                            {(() => {
                              const a = deriveAction(f)
                              return (
                                <Badge variant={a.action === 'START' ? 'green' : a.action === 'PAUSE' ? 'amber' : 'red'}>
                                  {a.action}
                                </Badge>
                              )
                            })()}
                          </td>
                        </tr>
                      ))}
                  </tbody>
                </table>
              </div>
            </Panel>
          )}

          <p className="pb-4 text-center text-[0.65rem] text-[#8A9CB5]">
            Analytics computed from latest recommendation session · Past performance does not guarantee future results
          </p>
        </div>
      )}
    </Shell>
  )
}
