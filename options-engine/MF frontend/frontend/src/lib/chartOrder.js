/**
 * chartOrder — tooltip ordering for the growth comparison chart.
 *
 * Two Recharts facts drive this:
 *  1. `Tooltip`'s default `itemSorter` is `'name'`, so the hover card would be
 *     sorted ALPHABETICALLY ("A plain 60/40" first) regardless of the `<Line>` order.
 *  2. The sorter is applied through a lodash-style `sortBy`, which sorts
 *     **ascending** — so `'value'` would put the smallest line first.
 *
 * The owner wants the hover card to read like the chart: **highest line at the top,
 * lowest at the bottom**. That is `-value` (descending), which is what
 * ``tooltipItemSorter`` returns.
 */

/** Descending by value ⇒ the same top-to-bottom order as the plotted lines. */
export function tooltipItemSorter(item) {
  const v = Number(item?.value)
  return Number.isFinite(v) ? -v : Number.POSITIVE_INFINITY   // missing → last
}

// Kept for the glide-path chart, which is a *stacked* area: its tooltip should read
// in the stack order (equity → debt → gold → arbitrage) rather than by value.
export const SLEEVE_RANK = { equity: 0, debt: 1, gold: 2, arbitrage: 3, other: 4 }

export function sleeveTooltipSorter(item) {
  const key = item?.dataKey ?? item?.name
  return key in SLEEVE_RANK ? SLEEVE_RANK[key] : 100
}
