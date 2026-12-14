/**
 * recommendColors — one colour per asset-class sleeve, shared by every visual on
 * the Recommendations page (stacked bar, treemap, donut, glide path, risk
 * contribution, hedge), so a sleeve reads the same everywhere.
 *
 * Two variants, because one colour cannot do both jobs on a near-black surface:
 *  - `SLEEVE_COLORS`      — **deep, saturated fills** for areas (bars, donut,
 *                           treemap). Premium and high-contrast against the dark
 *                           UI; paired with light labels.
 *  - `SLEEVE_LINE_COLORS` — **lighter strokes** for thin marks (glide-path areas,
 *                           chart lines, legend dots) that would disappear if drawn
 *                           in the deep fill colour.
 */

export const SLEEVE_COLORS = {
  equity: '#2F6DB5',      // deep azure
  overseas: '#3D8FA8',    // overseas azure-teal
  debt: '#0E7C6B',        // deep teal
  gold: '#8C6D1F',        // deep bronze
  silver: '#6F7D8C',      // silver
  arbitrage: '#6D4FB0',   // deep violet
  other: '#4A5566',       // slate
}

export const SLEEVE_LINE_COLORS = {
  equity: '#5B9BD5',
  overseas: '#6BC5D8',
  debt: '#2FB3A0',
  gold: '#D4A94A',
  silver: '#C7D3E0',
  arbitrage: '#A98BE0',
  other: '#8A97A8',
}

export const SLEEVE_LABELS = {
  equity: 'Indian equity',
  overseas: 'Overseas equity',
  debt: 'Debt',
  gold: 'Gold',
  silver: 'Silver',
  arbitrage: 'Arbitrage',
  other: 'Other',
}

export const SLEEVE_ORDER = ['equity', 'overseas', 'gold', 'silver', 'debt', 'arbitrage', 'other']

export function sleeveColor(sleeve) {
  return SLEEVE_COLORS[sleeve] || SLEEVE_COLORS.other
}

/** Lighter variant for thin marks on a dark background. */
export function sleeveLineColor(sleeve) {
  return SLEEVE_LINE_COLORS[sleeve] || SLEEVE_LINE_COLORS.other
}

export function sleeveLabel(sleeve) {
  return SLEEVE_LABELS[sleeve] || sleeve
}

/** Sleeves present in a set of funds (from the policy scorecard or the funds). */
export function orderedSleeves(present) {
  const set = new Set(present || [])
  return SLEEVE_ORDER.filter((s) => set.has(s))
}
