import { useMemo } from 'react'
import { theme } from '../../lib/theme'
import { formatNum, toNum } from '../../lib/format'
import { VizEmpty, withAlpha } from './_shared'

/**
 * Funds × periods heatmap with quartile colouring and an optional score column.
 *
 * Implemented as a semantic table (heatmaps are not a native recharts chart) so
 * cells tile cleanly and long period lists scroll horizontally. Quartiles are
 * computed per period across the supplied funds: the fund with the highest value
 * sits in Q1 (best). Values are never invented — a fund without a value for a
 * period renders an em dash and is excluded from that period's ranking.
 *
 * funds:   [{ id, name/label, ticker?, isTarget?, values: { [periodKey]: number|null }, score?: number|null }]
 * periods: [{ key, label }]
 */

const QUARTILE_STYLE = {
  1: { bg: withAlpha(theme.positive.base, 0.28), border: withAlpha(theme.positive.base, 0.45), text: theme.positive.light },
  2: { bg: withAlpha(theme.accent.base, 0.22), border: withAlpha(theme.accent.base, 0.4), text: theme.accent.light },
  3: { bg: withAlpha(theme.warning.base, 0.2), border: withAlpha(theme.warning.base, 0.38), text: theme.warning.light },
  4: { bg: withAlpha(theme.negative.base, 0.26), border: withAlpha(theme.negative.base, 0.44), text: theme.negative.light },
}

/** Percentile-style quartile (1 = best) of `value` within an ascending array. */
function quartileOf(value, sortedAsc) {
  const n = sortedAsc.length
  if (n === 0) return null
  let below = 0
  let equal = 0
  for (const v of sortedAsc) {
    if (v < value) below += 1
    else if (v === value) equal += 1
  }
  const rank = (below + 0.5 * equal) / n
  if (rank >= 0.75) return 1
  if (rank >= 0.5) return 2
  if (rank >= 0.25) return 3
  return 4
}

function scoreColor(score) {
  if (score == null) return theme.text.muted
  if (score >= 75) return theme.positive.base
  if (score >= 40) return theme.warning.base
  return theme.negative.base
}

export default function ConsistencyHeatmap({
  funds,
  periods,
  scoreLabel = 'Consistency',
  asOfDate,
  unit = '%',
  height = 180,
}) {
  const cols = useMemo(() => (periods || []).filter((p) => p && p.key), [periods])

  const rows = useMemo(
    () => (funds || []).filter((f) => cols.some((c) => toNum(f?.values?.[c.key]) != null)),
    [funds, cols],
  )

  const columnValues = useMemo(() => {
    const map = {}
    for (const c of cols) {
      map[c.key] = rows
        .map((f) => toNum(f.values[c.key]))
        .filter((v) => v != null)
        .sort((a, b) => a - b)
    }
    return map
  }, [rows, cols])

  if (rows.length === 0 || cols.length === 0) {
    return (
      <VizEmpty
        title="No consistency data"
        hint="Rolling-return history is required for each compared fund to build this heatmap."
        height={height}
      />
    )
  }

  const hasScore = rows.some((f) => toNum(f.score) != null)

  return (
    <div className="w-full">
      <div className="overflow-x-auto">
        <table className="w-full min-w-[480px] border-collapse text-xs" aria-label="Rolling-return consistency heatmap">
          <caption className="sr-only">Rolling-return consistency heatmap: funds (rows) by period (columns), per-period quartiles</caption>
          <thead>
            <tr>
              <th
                scope="col"
                className="sticky left-0 z-10 px-2 py-2 text-left text-[10px] font-semibold uppercase tracking-wider"
                style={{ background: theme.background.card, color: theme.text.muted }}
              >
                {asOfDate ? `Fund · ${asOfDate}` : 'Fund'}
              </th>
              {cols.map((c) => (
                <th
                  key={c.key}
                  scope="col"
                  className="px-2 py-2 text-center text-[10px] font-semibold uppercase tracking-wider"
                  style={{ color: theme.text.secondary }}
                >
                  {c.label}
                </th>
              ))}
              {hasScore && (
                <th
                  scope="col"
                  className="px-2 py-2 text-center text-[10px] font-semibold uppercase tracking-wider"
                  style={{ color: theme.text.secondary }}
                >
                  {scoreLabel}
                </th>
              )}
            </tr>
          </thead>
          <tbody>
            {rows.map((fund) => {
              const label = fund.name || fund.label || fund.ticker || fund.id
              return (
                <tr key={fund.id ?? label} className="group">
                  <td className="sticky left-0 z-10 whitespace-nowrap px-2 py-1.5" style={{ background: theme.background.card }}>
                    <div className="flex items-center gap-2">
                      <span
                        className="font-mono text-[11px] font-semibold"
                        style={{ color: fund.isTarget ? theme.accent.base : theme.text.primary }}
                      >
                        {String(label).length > 26 ? `${String(label).slice(0, 25)}…` : label}
                      </span>
                      {fund.isTarget ? (
                        <span
                          className="rounded border px-1.5 py-0.5 text-[9px] font-semibold"
                          style={{ color: theme.accent.base, borderColor: theme.accent.border, background: theme.accent.bgSoft }}
                        >
                          YOUR FUND
                        </span>
                      ) : null}
                    </div>
                  </td>
                  {cols.map((c) => {
                    const v = toNum(fund.values?.[c.key])
                    const q = v == null ? null : quartileOf(v, columnValues[c.key])
                    const style = q ? QUARTILE_STYLE[q] : null
                    return (
                      <td key={c.key} className="p-1">
                        <div
                          className="flex h-8 items-center justify-center rounded-md border transition-colors"
                          style={{ background: style?.bg ?? 'rgba(148,163,184,0.06)', borderColor: style?.border ?? 'transparent' }}
                          title={v != null ? `${label} · ${c.label}: ${formatNum(v, 1)}${unit}${q ? ` (Q${q})` : ''}` : `${label} · ${c.label}: —`}
                        >
                          <span
                            className="font-mono text-[11px] font-medium tabular-nums"
                            style={{ color: v == null ? theme.text.muted : (style?.text ?? theme.text.primary) }}
                          >
                            {v != null ? `${formatNum(v, 1)}${unit}` : '—'}
                          </span>
                        </div>
                      </td>
                    )
                  })}
                  {hasScore && (
                    <td className="px-2 py-1.5 text-center">
                      {toNum(fund.score) != null ? (
                        <span className="font-mono text-[11px] font-semibold tabular-nums" style={{ color: scoreColor(toNum(fund.score)) }}>
                          {formatNum(toNum(fund.score), 1)}
                          {unit === '%' ? '%' : ''}
                        </span>
                      ) : (
                        <span className="text-[10px]" style={{ color: theme.text.muted }}>—</span>
                      )}
                    </td>
                  )}
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
      <div className="mt-2 flex flex-wrap items-center gap-4 px-1">
        <span className="text-[9px]" style={{ color: theme.text.muted }}>
          per-period quartile · Q1 best → Q4 worst
        </span>
        {[1, 2, 3, 4].map((q) => (
          <span key={q} className="flex items-center gap-1.5 text-[9px]" style={{ color: theme.text.muted }}>
            <span className="h-2 w-3 rounded-sm" style={{ background: QUARTILE_STYLE[q].bg, border: `1px solid ${QUARTILE_STYLE[q].border}` }} /> Q{q}
          </span>
        ))}
        {hasScore && (
          <span className="text-[9px]" style={{ color: theme.text.muted }}>
            {scoreLabel} = weighted % of positive rolling windows
          </span>
        )}
      </div>
    </div>
  )
}
