import { useQuery } from '@tanstack/react-query'
import { getPerformanceReference } from '../../api/funds'
import { theme } from '../../lib/theme'

/**
 * PerformanceReference (UX-022 / UX-023) — the two disclosure facts every performance surface owes a
 * reader:
 *
 *   * **Benchmark parity.** SEBI's advertisement circular requires a performance disclosure to state
 *     the **benchmark return for the same period**. A 3Y CAGR with nothing beside it tells a reader
 *     nothing about whether it is good.
 *   * **Ranking currency.** A published ranking must be **current to the most recent quarter ended**,
 *     and a rank with no date is one the reader cannot interpret.
 *
 * `showBenchmark` is off where no single category applies (the Screener over a multi-category
 * result set); the freshness stamp is always shown, because it is a property of the list itself.
 */

const fmtPct = (v) => (v == null ? '—' : `${(Number(v) * 100).toFixed(1)}%`)

export default function PerformanceReference({ category, planType, showBenchmark = true, className = '' }) {
  const q = useQuery({
    queryKey: ['performance-reference', category || null, planType || null],
    staleTime: 30 * 60 * 1000,
    retry: false,
    queryFn: async () => (await getPerformanceReference({ category, planType })).data,
  })
  const d = q.data
  if (!d) return null

  const ref = d.benchmark || {}
  const med = d.category_median || {}
  const hasBenchmark = showBenchmark && (d.benchmark_code || Object.values(ref).some((v) => v != null))

  return (
    <div className={`flex flex-wrap items-center gap-x-4 gap-y-1 text-[0.7rem] ${className}`}>
      {hasBenchmark && (
        <span className="flex flex-wrap items-center gap-x-2" style={{ color: theme.text.secondary }}>
          <span className="font-semibold" style={{ color: theme.text.muted }}>
            Benchmark{d.benchmark_code ? ` (${d.benchmark_code})` : ''}
          </span>
          <span>1Y {fmtPct(ref.cagr_1y)}</span>
          <span>3Y {fmtPct(ref.cagr_3y)}</span>
          <span>5Y {fmtPct(ref.cagr_5y)}</span>
          {Object.values(med).some((v) => v != null) && (
            <span style={{ color: theme.text.muted }}>
              · category median 3Y {fmtPct(med.cagr_3y)}
              {d.n_peers ? ` (${d.n_peers} peers)` : ''}
            </span>
          )}
        </span>
      )}
      {d.ranking_period_end && (
        <span style={{ color: theme.text.muted }}>
          Ranking current to {d.ranking_period_label} ({d.ranking_period_end})
        </span>
      )}
      {d.as_of && (
        <span style={{ color: theme.text.muted }}>metrics as of {d.as_of}</span>
      )}
    </div>
  )
}
