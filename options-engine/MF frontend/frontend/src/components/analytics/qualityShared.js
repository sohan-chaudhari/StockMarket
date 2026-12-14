/**
 * Shared, deterministic helpers for the answer-first fund surfaces.
 *
 * Everything here reads *only* fields already present in existing API payloads
 * (quality-tier, peer-analysis, fund detail). No value is invented: when a
 * source is absent the caller renders an honest "data unavailable" state.
 */
import { theme } from '../../lib/theme'

// Pre-registered pillar weights (backend app.quant.quality_tier.PILLAR_WEIGHTS).
export const PILLAR_WEIGHTS = {
  downside: 0.30,
  consistency: 0.25,
  risk_adjusted: 0.20,
  cost: 0.15,
  data_capacity: 0.10,
}

export const PILLAR_LABEL = {
  downside: 'Downside / risk',
  consistency: 'Consistency',
  risk_adjusted: 'Risk-adjusted',
  cost: 'Cost',
  data_capacity: 'Data / capacity',
}

// Metric -> pillar, restricted to metrics that actually appear in the
// peer-analysis `metric_ranks` payload (backend PILLAR_FEATURE_MAP).
export const METRIC_PILLAR = {
  max_drawdown: 'downside',
  ulcer_index: 'downside',
  rolling_consistency: 'consistency',
  sortino_3y: 'risk_adjusted',
  calmar: 'risk_adjusted',
  ter_percent: 'cost',
}

export const METRIC_LABEL = {
  cagr_3y: '3Y CAGR',
  cagr_5y: '5Y CAGR',
  sharpe_3y: 'Sharpe (3Y)',
  sortino_3y: 'Sortino (3Y)',
  max_drawdown: 'Max Drawdown',
  alpha_3y: 'Alpha (3Y)',
  rolling_consistency: 'Consistency',
  volatility_3y: 'Volatility (3Y)',
  information_ratio: 'Info Ratio',
  calmar: 'Calmar',
  ter_percent: 'TER',
  ulcer_index: 'Ulcer Index',
  top10_concentration: 'Top-10 Conc.',
  momentum_3_1m: 'Momentum 3-1M',
  momentum_6_1m: 'Momentum 6-1M',
  momentum_12_1m: 'Momentum 12-1M',
}

const DECIMAL_METRICS = new Set([
  'cagr_3y', 'cagr_5y', 'alpha_3y', 'rolling_consistency', 'volatility_3y',
  'max_drawdown', 'momentum_3_1m', 'momentum_6_1m', 'momentum_12_1m',
])

// Already expressed in percent units by the backend (NOT decimals).
const PLAIN_PCT_METRICS = new Set(['ter_percent', 'top10_concentration', 'ulcer_index'])

export function metricLabel(key) {
  return METRIC_LABEL[key] || key
}

/** Format a raw metric using the app-wide convention (decimals × 100). */
export function formatMetric(metric, value) {
  if (value == null || !Number.isFinite(value)) return 'Data unavailable'
  if (DECIMAL_METRICS.has(metric)) return `${(value * 100).toFixed(2)}%`
  if (PLAIN_PCT_METRICS.has(metric)) return `${value.toFixed(2)}%`
  return value.toFixed(3)
}

/** Quartile 1 (best) … 4 from a 0–100 percentile. */
export function quartileFromPercentile(p) {
  if (p == null || !Number.isFinite(p)) return null
  if (p >= 75) return 1
  if (p >= 50) return 2
  if (p >= 25) return 3
  return 4
}

/**
 * Deterministic verdict sentence from the quality-tier payload.
 * Never calls an LLM; wording is a pure function of tier + pillar scores.
 */
export function buildVerdict(qt) {
  if (!qt) return null
  const tier = qt.tier_display || qt.tier
  const p = qt.pillars || {}

  const base = {
    Top: 'Top-quartile category performer',
    Good: 'Above-median category performer',
    Weak: 'Below-median category performer',
    AVOID: 'Flagged on hard quality gates',
    INSUFFICIENT_DATA: 'Insufficient certified data to classify',
  }[tier] || 'Quality classification unavailable'

  if (tier === 'AVOID' || tier === 'INSUFFICIENT_DATA') {
    const flags = Array.isArray(qt.veto_flags) && qt.veto_flags.length
      ? ` — ${qt.veto_flags.join(', ').replace(/_/g, ' ')}`
      : ''
    return `${base}${flags}.`
  }

  const positives = []
  const negatives = []
  if (p.downside != null && p.downside >= 65) positives.push('strong downside control')
  else if (p.downside != null && p.downside <= 35) negatives.push('weaker downside control')
  if (p.consistency != null && p.consistency >= 65) positives.push('consistent rolling returns')
  if (p.risk_adjusted != null && p.risk_adjusted >= 65) positives.push('strong risk-adjusted returns')
  if (p.cost != null && p.cost >= 65) positives.push('low relative cost')

  const tail = positives.length
    ? `; ${positives.slice(0, 2).join(', ')}`
    : negatives.length
      ? `; ${negatives[0]}`
      : ''

  const reliability = qt.return_reliable === false
    ? '; tier-return separation not certified for this category'
    : ''

  return `${base}${tail}${reliability}.`
}

/**
 * Rank the metrics that map to a tier pillar by their estimated contribution
 * to the tier score, using category percentiles from peer-analysis and the
 * pre-registered pillar weights. Contribution per metric (points, 0–100):
 *   percentile × pillar_weight ÷ (present members in that pillar)
 * which reconstructs the pillar's weighted contribution when the observed
 * member set matches the pillar definition.
 */
export function buildDrivers(peer) {
  const ranks = peer?.metric_ranks
  if (!Array.isArray(ranks) || ranks.length === 0) return []

  const observed = ranks.filter(
    (m) => m.value != null && m.percentile != null && METRIC_PILLAR[m.metric],
  )
  if (observed.length === 0) return []

  const counts = {}
  for (const m of observed) {
    const pillar = METRIC_PILLAR[m.metric]
    counts[pillar] = (counts[pillar] || 0) + 1
  }
  const presentWeight = Object.keys(counts).reduce(
    (sum, k) => sum + (PILLAR_WEIGHTS[k] || 0), 0,
  )
  if (presentWeight <= 0) return []

  return observed
    .map((m) => {
      const pillar = METRIC_PILLAR[m.metric]
      const w = (PILLAR_WEIGHTS[pillar] || 0) / presentWeight
      return {
        metric: m.metric,
        value: m.value,
        percentile: m.percentile,
        pillar,
        contribution: (m.percentile * w) / counts[pillar],
      }
    })
    .sort((a, b) => b.contribution - a.contribution)
    .slice(0, 3)
}

/**
 * SEBI-Riskometer-*style* band derived from 3Y annualised volatility.
 * This is a descriptive band, NOT the official SEBI riskometer mark.
 */
export function riskBand(volatility3y) {
  if (volatility3y == null || !Number.isFinite(volatility3y)) return null
  const pct = Math.abs(volatility3y) > 1.5 ? volatility3y : volatility3y * 100
  if (pct < 10) return { label: 'Low', variant: 'green', pct }
  if (pct < 15) return { label: 'Moderate', variant: 'blue', pct }
  if (pct < 20) return { label: 'High', variant: 'amber', pct }
  return { label: 'Very High', variant: 'red', pct }
}

export function driverColor(contribution) {
  if (contribution == null) return theme.text.muted
  if (contribution >= 15) return theme.positive.base
  if (contribution >= 8) return theme.warning.base
  return theme.negative.base
}
