import { useMemo, useState } from 'react'
import {
  LineChart, Line, XAxis, YAxis, CartesianGrid, Tooltip, Legend, ResponsiveContainer,
} from 'recharts'
import client from '../../api/client'
import { useQuery } from '@tanstack/react-query'
import { Panel, SkeletonLoader, EmptyState, Button } from '../ui'

/**
 * GrowthOf10000 — "Growth of ₹10,000": the fund and its category benchmark,
 * both rebased to ₹10,000 at the window start (the Fidelity/Morningstar
 * standard). Real NAV series only; a missing benchmark is shown as absent.
 */
const SERIES = {
  fund: { label: 'This fund', color: '#7BA8D0' },
  benchmark: { label: 'Benchmark', color: '#8FA6C4' },
}

function inr(v) {
  return `₹${Number(v).toLocaleString('en-IN', { maximumFractionDigits: 0 })}`
}

function GrowthTip({ active, payload, label }) {
  if (!active || !payload?.length) return null
  return (
    <div className="rounded-lg border border-[rgba(148,163,184,0.15)] bg-[#111111] px-3 py-2 text-[0.75rem] shadow-[0_8px_24px_rgba(0,0,0,0.5)]">
      <div className="mb-1 font-medium text-[#E5E7EB]">{label}</div>
      {payload.map((p) => (
        <div key={p.dataKey} className="flex items-center justify-between gap-4">
          <span className="inline-flex items-center gap-1.5 text-[#94A3B8]">
            <span className="inline-block h-2 w-2 rounded-full" style={{ background: p.color }} />
            {SERIES[p.dataKey]?.label || p.dataKey}
          </span>
          <span className="font-mono tabular-nums text-[#E5E7EB]">{p.value == null ? '—' : inr(p.value)}</span>
        </div>
      ))}
    </div>
  )
}

export default function GrowthOf10000({ schemeCode }) {
  /* Cached by scheme code. The growth series is derived from NAV history, which is rebuilt nightly,
     so it does not change while someone is browsing - re-requesting it on every mount of this tab
     was pure waste. The 422 -> 'empty' distinction is preserved from the original. */
  const growthQuery = useQuery({
    queryKey: ['fund-growth', String(schemeCode)],
    queryFn: async () => (
      await client.get(`/funds/${schemeCode}/growth`, { params: { years: 5 } })
    ).data,
    staleTime: 10 * 60 * 1000,
  })
  const raw = growthQuery.data ?? null
  const status = growthQuery.isLoading
    ? 'loading'
    : (growthQuery.error
      ? (growthQuery.error?.response?.status === 422 ? 'empty' : 'error')
      : 'ok')
  const [range, setRange] = useState('5Y')

  const series = useMemo(() => {
    const src = raw?.series || []
    if (!src.length) return []
    const years = { '1Y': 1, '3Y': 3, '5Y': 5 }[range]
    const last = new Date(src[src.length - 1].date)
    const start = new Date(last)
    start.setFullYear(start.getFullYear() - years)
    const cut = src.filter((p) => new Date(p.date) >= start)
    if (cut.length < 2) return []
    const f0 = cut[0].fund
    const b0 = cut[0].benchmark
    return cut.map((p) => ({
      date: p.date.slice(0, 7),
      fund: Number((p.fund / f0 * 10000).toFixed(0)),
      benchmark: p.benchmark != null && b0 ? Number((p.benchmark / b0 * 10000).toFixed(0)) : null,
    }))
  }, [raw, range])

  const hasBench = series.some((p) => p.benchmark != null)

  return (
    <Panel
      title="Growth of ₹10,000"
      subtitle={raw?.benchmark_code ? `Fund vs ${raw.benchmark_code} · rebased to ₹10,000` : 'Rebased to ₹10,000'}
      action={
        <div className="flex items-center gap-1 rounded-md border border-[rgba(255,255,255,0.08)] p-0.5">
          {['1Y', '3Y', '5Y'].map((r) => (
            <Button key={r} variant={range === r ? 'primary' : 'ghost'} size="sm" onClick={() => setRange(r)}>{r}</Button>
          ))}
        </div>
      }
    >
      {status === 'loading' && <SkeletonLoader variant="chart" height={300} />}
      {status === 'error' && <p className="text-[0.8rem] text-[#8A9CB5]">Growth series unavailable for this fund.</p>}
      {status === 'empty' && <EmptyState title="Not enough NAV history" reason="A ₹10,000 growth series needs a longer NAV window." />}

      {status === 'ok' && series.length > 1 && (
        <>
          <div className="h-[300px] w-full">
            <ResponsiveContainer width="100%" height="100%">
              <LineChart data={series} margin={{ top: 8, right: 16, left: -6, bottom: 0 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="rgba(255,255,255,0.05)" vertical={false} />
                <XAxis dataKey="date" tick={{ fill: '#94A3B8', fontSize: 11 }} axisLine={{ stroke: 'rgba(255,255,255,0.1)' }} tickLine={false} minTickGap={28} />
                <YAxis tick={{ fill: '#8A9CB5', fontSize: 11 }} axisLine={false} tickLine={false} width={64} tickFormatter={(v) => `₹${(v / 1000).toFixed(0)}k`} domain={['auto', 'auto']} />
                <Tooltip content={<GrowthTip />} />
                <Legend wrapperStyle={{ fontSize: 12, color: '#94A3B8' }} iconType="plainline" />
                <Line type="monotone" dataKey="fund" name="This fund" stroke={SERIES.fund.color} strokeWidth="2.4" dot={false} />
                {hasBench && <Line type="monotone" dataKey="benchmark" name="Benchmark" stroke={SERIES.benchmark.color} strokeWidth="2" strokeDasharray="5 4" dot={false} connectNulls />}
              </LineChart>
            </ResponsiveContainer>
          </div>
          <p className="mt-2 text-[0.7rem] leading-relaxed text-[#8A9CB5]">
            Both series start at ₹10,000 at the window open. A missing benchmark line means the benchmark NAV
            isn't available for this window — never estimated. Source: {raw?.source}.
          </p>
        </>
      )}

      {status === 'ok' && series.length <= 1 && (
        <p className="text-[0.8rem] text-[#8A9CB5]">Not enough points in this range.</p>
      )}
    </Panel>
  )
}
