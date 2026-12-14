/**
 * compareMetrics — shared metric formatting + labels for the Compare page, so
 * the matrix, the hero cards and the charts all render the same value the same
 * way. Units are mixed within `unit === '%'` (CAGR/alpha/volatility are
 * decimals; top10_concentration is already a percent), hence an explicit
 * formatter per metric_name.
 */

export const METRIC_FMT = {
  cagr_1y: v => `${(v * 100).toFixed(1)}%`,
  cagr_3y: v => `${(v * 100).toFixed(1)}%`,
  cagr_5y: v => `${(v * 100).toFixed(1)}%`,
  sharpe_3y: v => v.toFixed(2),
  sortino_3y: v => v.toFixed(2),
  calmar: v => v.toFixed(2),
  max_drawdown: v => `${(Math.abs(v) * 100).toFixed(1)}%`,
  alpha_3y: v => `${(v * 100).toFixed(2)}%`,
  beta_3y: v => v.toFixed(2),
  information_ratio: v => v.toFixed(2),
  volatility_3y: v => `${(v * 100).toFixed(1)}%`,
  ter_percent: v => `${v.toFixed(2)}%`,
  ulcer_index: v => v.toFixed(2),
  rolling_consistency: v => v.toFixed(2),
  composite_score: v => v.toFixed(1),
  top10_concentration: v => `${v.toFixed(1)}%`,
}

export function fmtMetric(name, v) {
  if (v == null) return '—'
  const f = METRIC_FMT[name]
  return f ? f(v) : String(v)
}

export function shortName(name, max = 34) {
  if (!name) return ''
  return name.length > max ? `${name.slice(0, max - 1)}…` : name
}

/** Value formatter for a reference marker (category average / benchmark). */
export function fmtReference(name, v) {
  return fmtMetric(name, v)
}
