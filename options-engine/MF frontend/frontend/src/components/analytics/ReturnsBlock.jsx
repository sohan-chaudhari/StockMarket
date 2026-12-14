import { useMemo } from 'react'

// Stable identity, so a ?? {} fallback does not invalidate downstream useMemo deps every render.
const EMPTY_OBJECT = Object.freeze({})
import {
  BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip, Legend, ResponsiveContainer,
} from 'recharts'
import client from '../../api/client'
import { useQuery } from '@tanstack/react-query'
import { getRollingReturns } from '../../api/funds'
import { Panel, SkeletonLoader, EmptyState } from '../ui'
import { theme } from '../../lib/theme'
import { formatPct } from '../../lib/format'

/**
 * Returns — a grouped bar chart (Fund · Category · Benchmark) over 1Y / 3Y / 5Y,
 * the industry-standard comparison. Fund returns are point-to-point from NAV;
 * the category average and the benchmark come from the certified PIT sources and
 * are only shown where the data exists (never estimated).
 */
const PERIODS = [
  { key: '1Y', label: '1 year', months: 12 },
  { key: '3Y', label: '3 year', months: 36 },
  { key: '5Y', label: '5 year', months: 60 },
]
const BENCH_LOOKBACK = { '1Y': 252, '3Y': 756, '5Y': 1260 }
const SERIES = [
  { key: 'fund', label: 'Fund', color: '#7BA8D0' },
  { key: 'category', label: 'Category avg', color: '#C9B473' },
  { key: 'benchmark', label: 'Benchmark', color: '#8FA6C4' },
]

function pctMonths(series, months) {
  if (!series?.length || !months) return null
  const last = series[series.length - 1]
  const target = new Date(last.date)
  target.setMonth(target.getMonth() - months)
  const start = series.find((p) => new Date(p.date) >= target) || series[0]
  if (!start?.nav || !last?.nav) return null
  const value = (last.nav / start.nav - 1) * 100
  return Number.isFinite(value) ? value : null
}

function ChartTip({ active, payload, label }) {
  if (!active || !payload?.length) return null
  return (
    <div className="rounded-lg border border-[rgba(148,163,184,0.15)] bg-[#111111] px-3 py-2 text-[0.75rem] shadow-[0_8px_24px_rgba(0,0,0,0.5)]">
      <div className="mb-1 font-medium text-[#E5E7EB]">{label}</div>
      {payload.map((p) => (
        <div key={p.dataKey} className="flex items-center justify-between gap-4">
          <span className="inline-flex items-center gap-1.5 text-[#94A3B8]">
            <span className="inline-block h-2 w-2 rounded-full" style={{ background: p.color }} />
            {p.name}
          </span>
          <span className="font-mono tabular-nums text-[#E5E7EB]">{p.value == null ? '—' : formatPct(p.value)}</span>
        </div>
      ))}
    </div>
  )
}

export default function ReturnsBlock({ schemeCode, benchmarkCode }) {

  /* Cached by scheme code. Four reads (NAV history, rolling returns, category average, and a
     per-lookback benchmark fan-out) used to re-run on every mount of this tab. They are combined
     into ONE cached query because the component renders them as a single block with one loading
     state - and `Promise.allSettled` semantics are preserved: only a NAV failure surfaces as an
     error, the rest degrade quietly. */
  const returnsQuery = useQuery({
    queryKey: ['fund-returns', String(schemeCode)],
    staleTime: 10 * 60 * 1000,
    queryFn: async () => {
      const navReq = client.get(`/funds/${schemeCode}/nav-history`, { params: { years: 5, resample: 'daily' } })
      const rollingReq = getRollingReturns(schemeCode)
      const catReq = client.get(`/funds/${schemeCode}/category-average`)
      const benchReqs = Object.entries(BENCH_LOOKBACK).map(([key, days]) =>
        client.get(`/funds/${schemeCode}/return-attribution`, { params: { lookback_days: days } })
          .then((r) => ({ key, value: r.data.benchmark_return_ann_pct }))
          .catch(() => ({ key, value: null })))

      const [navRes, rollRes, benchRes, catRes] = await Promise.allSettled(
        [navReq, rollingReq, Promise.all(benchReqs), catReq],
      )
      const out = { nav: null, rolling: null, bench: {}, catAvg: null, error: '' }
      if (navRes.status === 'fulfilled') out.nav = navRes.value.data
      else out.error = navRes.reason?.response?.data?.error || 'Failed to load NAV history'
      if (rollRes.status === 'fulfilled') out.rolling = rollRes.value.data
      if (benchRes.status === 'fulfilled') {
        for (const item of benchRes.value) out.bench[item.key] = item.value
      }
      if (catRes.status === 'fulfilled') out.catAvg = catRes.value.data
      return out
    },
  })

  const nav = returnsQuery.data?.nav ?? null
  const rolling = returnsQuery.data?.rolling ?? null
  const bench = returnsQuery.data?.bench ?? EMPTY_OBJECT
  const catAvg = returnsQuery.data?.catAvg ?? null
  const loading = returnsQuery.isLoading
  const error = returnsQuery.data?.error ?? ''

  const series = useMemo(() => nav?.nav_history || [], [nav])

  const rows = useMemo(() => PERIODS.map((p) => {
    const fund = pctMonths(series, p.months)
    const c = catAvg?.periods?.[p.key]?.category
    const category = c && c.n ? c.mean : null
    return {
      period: p.label,
      fund,
      category,
      benchmark: bench[p.key] ?? null,
    }
  }), [series, catAvg, bench])

  const catN = catAvg?.n_peers
  const rolling3 = (rolling?.windows || []).find((w) => w.label === '3Y')
  const asOf = series.length ? series[series.length - 1].date : null

  if (loading) return <Panel title="Returns"><SkeletonLoader variant="chart" height={300} /></Panel>

  const hasAny = rows.some((r) => r.fund != null || r.category != null || r.benchmark != null)

  return (
    <Panel
      title="Returns"
      subtitle={asOf ? `Annualised · point-to-point from fund NAV · as of ${asOf}` : 'Annualised returns'}
    >
      {error && (
        <div className="mb-3 rounded-lg border px-3 py-2 text-[0.8rem]" style={{ borderColor: theme.negative.border, background: theme.negative.bgSoft, color: theme.negative.base }}>
          {error}
        </div>
      )}

      {!hasAny && !error ? (
        <EmptyState title="No returns available" reason="This fund has no NAV history to compute returns." />
      ) : (
        <div className="h-[300px] w-full">
          <ResponsiveContainer width="100%" height="100%">
            <BarChart data={rows} margin={{ top: 8, right: 12, left: -8, bottom: 4 }} barGap={4} barCategoryGap="26%">
              <CartesianGrid strokeDasharray="3 3" stroke="rgba(255,255,255,0.05)" vertical={false} />
              <XAxis dataKey="period" tick={{ fill: '#94A3B8', fontSize: 12 }} axisLine={{ stroke: 'rgba(255,255,255,0.12)' }} tickLine={false} />
              <YAxis tick={{ fill: '#8A9CB5', fontSize: 11 }} axisLine={false} tickLine={false} unit="%" width={46} />
              <Tooltip content={<ChartTip />} cursor={{ fill: 'rgba(255,255,255,0.03)' }} />
              <Legend wrapperStyle={{ fontSize: 12, color: '#94A3B8' }} iconType="circle" />
              {SERIES.map((s) => (
                <Bar key={s.key} dataKey={s.key} name={s.label} fill={s.color} radius={[3, 3, 0, 0]} maxBarSize={34} />
              ))}
            </BarChart>
          </ResponsiveContainer>
        </div>
      )}

      <p className="mt-2 text-[0.7rem] leading-relaxed text-[#8A9CB5]">
        Fund = point-to-point annualised from NAV. Category avg = mean annualised return of the fund's canonical peer
        group (same plan){catN ? `, ${catN} peers` : ''}, from the certified PIT snapshot (only the periods it carries).
        Benchmark = annualised, from return-attribution{benchmarkCode ? ` (${benchmarkCode})` : ''}. A missing bar means
        the data isn't available — never estimated.
      </p>

      {rolling3 && (
        <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1 rounded-lg border border-[rgba(255,255,255,0.06)] bg-[rgba(255,255,255,0.02)] px-3 py-2.5 text-[0.8rem] text-[#94A3B8]">
          <span className="label-xs">Rolling 3Y consistency</span>
          {rolling3.pct_beat_benchmark != null && (
            <span>beat benchmark in <span className="font-mono font-semibold" style={{ color: theme.accent.light }}>{rolling3.pct_beat_benchmark.toFixed(0)}%</span> of windows</span>
          )}
          {rolling3.min_return_pct != null && (
            <span>worst <span className="font-mono" style={{ color: theme.negative.base }}>{rolling3.min_return_pct.toFixed(1)}%</span></span>
          )}
        </div>
      )}
    </Panel>
  )
}
