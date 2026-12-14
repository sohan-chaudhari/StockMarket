import { useState } from 'react'
import { theme } from '../../lib/theme'

/**
 * GroupScoreBars — an alternative read of the matrix: each metric is normalised
 * to 0–100 within the comparison set (direction-aware), averaged into four
 * groups, and shown as four mini-bullets per entity. The category median and
 * benchmark are normalised **within the same set**, so their bars are real
 * relative positions, not invented numbers.
 *
 * Toggle: bar lengths are always the normalised score; the labels switch between
 * the score and the raw group average (native units).
 */

const GROUPS = [
  { key: 'returns', label: 'Returns', color: theme.positive.base, metrics: ['cagr_1y', 'cagr_3y', 'cagr_5y'] },
  { key: 'riskAdj', label: 'Risk-adjusted', color: theme.accent.base, metrics: ['sharpe_3y', 'sortino_3y', 'alpha_3y'] },
  { key: 'risk', label: 'Risk', color: theme.warning.base, metrics: ['max_drawdown', 'volatility_3y', 'beta_3y'] },
  { key: 'other', label: 'Other', color: theme.negative.base, metrics: ['calmar', 'information_ratio', 'rolling_consistency'] },
]

function short(name, n = 26) {
  if (!name) return ''
  return name.length > n ? `${name.slice(0, n - 1)}…` : name
}

export default function GroupScoreBars({ funds = [], metrics = [], reference }) {
  const [normalized, setNormalized] = useState(true)

  const metricMap = {}
  for (const m of metrics) metricMap[m.metric_name] = m

  // Entities to score: each fund, plus the category median and the benchmark.
  const entities = [
    ...funds.map(f => ({
      id: String(f.scheme_code),
      name: f.amc_short_name || f.scheme_name,
      full: f.scheme_name,
      color: f.color,
      value: (metric) => metricMap[metric]?.values?.[f.scheme_code] ?? null,
    })),
    {
      id: '__cat__',
      name: `Category avg${reference?.n_peers ? ` (${reference.n_peers})` : ''}`,
      color: theme.text.muted,
      value: (metric) => reference?.category_average?.[metric]?.median ?? null,
    },
    {
      id: '__bench__',
      name: reference?.benchmark_code || 'Benchmark',
      color: theme.text.muted,
      value: (metric) => reference?.benchmark?.[metric] ?? null,
    },
  ]

  // Per-metric normalisation across the entities (direction-aware).
  const metricScores = {}
  for (const [name, meta] of Object.entries(metricMap)) {
    const vals = entities.map(e => e.value(name)).filter(v => v != null).map(Number)
    if (vals.length < 2) continue
    const lo = Math.min(...vals)
    const hi = Math.max(...vals)
    metricScores[name] = {}
    for (const e of entities) {
      const v = e.value(name)
      if (v == null) continue
      let s = hi === lo ? 50 : ((Number(v) - lo) / (hi - lo)) * 100
      if (!meta.higher_is_better) s = 100 - s
      metricScores[name][e.id] = s
    }
  }

  const rows = entities.map((e) => {
    const groups = GROUPS.map((g) => {
      const scores = g.metrics.map(m => metricScores[m]?.[e.id]).filter(v => v != null)
      const raws = g.metrics.map(m => e.value(m)).filter(v => v != null).map(Number)
      const score = scores.length ? scores.reduce((a, b) => a + b, 0) / scores.length : null
      const rawMean = raws.length ? raws.reduce((a, b) => a + b, 0) / raws.length : null
      return { ...g, score, rawMean }
    })
    const total = groups.map(g => g.score).filter(v => v != null)
    return { ...e, groups, total: total.length ? total.reduce((a, b) => a + b, 0) / total.length : null }
  })

  const fmtRaw = (v, metricHint) => {
    if (v == null) return '—'
    if (metricHint === 'returns' || metricHint === 'risk') return `${(v * 100).toFixed(1)}%`
    return v.toFixed(2)
  }

  return (
    <div>
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-3">
          {GROUPS.map(g => (
            <span key={g.key} className="flex items-center gap-1.5 text-[0.65rem] text-[#94A3B8]">
              <span className="inline-block h-2.5 w-2.5 rounded-sm" style={{ background: g.color }} />
              {g.label}
            </span>
          ))}
        </div>
        <button
          type="button"
          onClick={() => setNormalized(n => !n)}
          aria-pressed={normalized}
          className="rounded border px-2 py-1 text-[0.65rem] font-medium transition-colors"
          style={{
            borderColor: normalized ? theme.accent.border : 'rgba(148,163,184,0.18)',
            background: normalized ? theme.accent.bgSoft : 'transparent',
            color: normalized ? theme.accent.light : theme.text.muted,
          }}
        >
          Normalize (0–100)
        </button>
      </div>

      <div className="space-y-2">
        {rows.map(r => (
          <div key={r.id} className="flex items-center gap-3">
            <span className="flex w-[150px] shrink-0 items-center gap-1.5">
              <span className="inline-block h-2 w-2 shrink-0 rounded-full" style={{ background: r.color }} />
              <span className="truncate text-[0.7rem]" style={{ color: r.id.startsWith('__') ? theme.text.muted : theme.text.primary }} title={r.full || r.name}>
                {short(r.name)}
              </span>
            </span>
            <span className="flex flex-1 gap-1">
              {r.groups.map(g => (
                <span key={g.key} className="relative h-6 flex-1 overflow-hidden rounded-[3px]" style={{ background: 'rgba(148,163,184,0.08)' }} title={`${g.label}: ${g.score == null ? '—' : `${g.score.toFixed(0)}/100`}`}>
                  <span
                    className="absolute inset-y-0 left-0"
                    style={{ width: `${Math.max(0, Math.min(100, g.score ?? 0))}%`, background: g.color, opacity: 0.85 }}
                  />
                  <span className="absolute inset-0 flex items-center justify-center text-[0.6rem] font-semibold text-[#0B0B0B]">
                    {normalized
                      ? (g.score == null ? '' : g.score.toFixed(0))
                      : (g.rawMean == null ? '' : fmtRaw(g.rawMean, g.key))}
                  </span>
                </span>
              ))}
            </span>
            <span className="num w-[42px] shrink-0 text-right text-[0.7rem] font-semibold text-[#CBD2DC]">
              {r.total == null ? '—' : r.total.toFixed(0)}
            </span>
          </div>
        ))}
      </div>

      <p className="mt-2 text-[0.65rem] text-[#8A9CB5]">
        Metrics normalised 0–100 within this comparison set, grouped as Returns (1/3/5Y CAGR), Risk-adjusted
        (Sharpe, Sortino, Alpha), Risk (Max DD, Volatility, Beta) and Other (Calmar, Info ratio, Consistency).
        The category median and benchmark are normalised in the same set. Right column = total score.
      </p>
    </div>
  )
}
