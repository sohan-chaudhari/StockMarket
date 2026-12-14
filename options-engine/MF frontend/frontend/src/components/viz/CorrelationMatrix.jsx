import { useMemo } from 'react'
import { theme } from '../../lib/theme'
import { formatNum, toNum } from '../../lib/format'
import { VizEmpty, withAlpha } from './_shared'

/**
 * Cross-category correlation heatmap (categories × categories).
 *
 * Rendered as a semantic table (heatmaps are not a native recharts chart).
 * Colour is a fixed diverging scale on [-1, 1]: strong positive (moves
 * together → little diversification) is accent blue, negative (hedge) is red,
 * near-zero is neutral. Values are never invented — a missing pair renders an
 * em dash.
 *
 * categories: string[]                       — ordered axis labels
 * matrix:     { [rowCat]: { [colCat]: number } }
 * clusters:   { [cat]: clusterId } | undefined — optional grouping badge
 */

const POS = theme.accent.base
const NEG = theme.negative.base

function cellColor(v) {
  if (v == null) return 'transparent'
  const t = Math.min(1, Math.abs(v))
  if (v > 0.02) return withAlpha(POS, 0.06 + t * 0.62)
  if (v < -0.02) return withAlpha(NEG, 0.06 + t * 0.62)
  return 'rgba(148,163,184,0.10)'
}

function textColor(v) {
  if (v == null) return theme.text.muted
  return Math.abs(v) > 0.45 ? theme.background.primary : theme.text.primary
}

export default function CorrelationMatrix({
  categories,
  matrix,
  clusters,
  height = 320,
  maxCategories = 14,
}) {
  const cats = useMemo(
    () => (categories || []).filter((c) => c != null).slice(0, maxCategories),
    [categories, maxCategories],
  )

  if (cats.length < 2 || !matrix) {
    return (
      <VizEmpty
        title="Correlation unavailable"
        hint="At least two categories with overlapping NAV history are required to build this matrix."
        height={height}
      />
    )
  }

  const hasCluster = clusters && Object.keys(clusters).length > 0

  return (
    <div className="w-full">
      <div className="overflow-x-auto">
        <table className="border-collapse text-xs" aria-label="Cross-category correlation matrix">
          <caption className="sr-only">Cross-category Pearson correlation matrix of category-average daily returns</caption>
          <thead>
            <tr>
              <th
                scope="col"
                className="sticky left-0 z-10 px-2 py-2 text-left text-[10px] font-semibold uppercase tracking-wider"
                style={{ background: theme.background.card, color: theme.text.muted }}
              >
                Category
              </th>
              {cats.map((c) => (
                <th
                  key={c}
                  scope="col"
                  className="px-1 py-2 text-center text-[9px] font-semibold align-bottom"
                  style={{ color: theme.text.secondary, minWidth: 58 }}
                  title={c}
                >
                  <div className="mx-auto max-w-[56px] leading-tight">
                    {String(c).length > 14 ? `${String(c).slice(0, 13)}…` : c}
                  </div>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {cats.map((rowCat) => (
              <tr key={rowCat} className="group">
                <td
                  className="sticky left-0 z-10 whitespace-nowrap px-2 py-1.5"
                  style={{ background: theme.background.card }}
                >
                  <div className="flex items-center gap-2">
                    <span className="text-[11px] font-medium" style={{ color: theme.text.primary }} title={rowCat}>
                      {String(rowCat).length > 22 ? `${String(rowCat).slice(0, 21)}…` : rowCat}
                    </span>
                    {hasCluster && clusters[rowCat] != null ? (
                      <span
                        className="rounded border px-1 py-0.5 text-[8px] font-semibold"
                        style={{
                          color: theme.accent.light,
                          borderColor: theme.accent.border,
                          background: theme.accent.bgSoft,
                        }}
                      >
                        C{clusters[rowCat]}
                      </span>
                    ) : null}
                  </div>
                </td>
                {cats.map((colCat) => {
                  const v = toNum(matrix?.[rowCat]?.[colCat])
                  const isDiag = rowCat === colCat
                  return (
                    <td key={colCat} className="p-0.5">
                      <div
                        className="flex h-7 items-center justify-center rounded-sm border border-transparent"
                        style={{ background: isDiag ? 'rgba(148,163,184,0.16)' : cellColor(v) }}
                        title={v != null ? `${rowCat} vs ${colCat}: ${formatNum(v, 2)}` : `${rowCat} vs ${colCat}: —`}
                      >
                        <span
                          className="font-mono text-[10px] font-medium tabular-nums"
                          style={{ color: isDiag ? theme.text.muted : textColor(v) }}
                        >
                          {v != null ? formatNum(v, 2) : '—'}
                        </span>
                      </div>
                    </td>
                  )
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="mt-2 flex flex-wrap items-center gap-4 px-1">
        <span className="text-[9px]" style={{ color: theme.text.muted }}>
          Pearson correlation of category-average daily returns
        </span>
        <span className="flex items-center gap-1.5 text-[9px]" style={{ color: theme.text.muted }}>
          <span className="h-2 w-3 rounded-sm" style={{ background: withAlpha(POS, 0.6) }} /> moves together
        </span>
        <span className="flex items-center gap-1.5 text-[9px]" style={{ color: theme.text.muted }}>
          <span className="h-2 w-3 rounded-sm" style={{ background: 'rgba(148,163,184,0.16)' }} /> independent
        </span>
        <span className="flex items-center gap-1.5 text-[9px]" style={{ color: theme.text.muted }}>
          <span className="h-2 w-3 rounded-sm" style={{ background: withAlpha(NEG, 0.6) }} /> hedge
        </span>
      </div>
    </div>
  )
}
