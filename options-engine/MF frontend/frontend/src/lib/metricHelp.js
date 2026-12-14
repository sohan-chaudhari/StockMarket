/**
 * metricHelp — a one-hop route from a metric to its explanation (UX-034).
 *
 * The audit's finding was that metric surnames (Sharpe, Sortino, Ulcer, Calmar…) were shown with no
 * inline definition and no link, so a user had to leave the page and hunt through Methodology. Each
 * metric now maps to the Methodology anchor that explains it — one hop, at the point of need.
 *
 * `sectionSlug` lives HERE and `Methodology.jsx` imports it, rather than the other way round: a lib
 * importing a page would pull the whole page (and its charts) into every consumer's chunk.
 */

/** Slugify a Methodology section title into its anchor id. */
export function sectionSlug(title) {
  return String(title || '')
    .toLowerCase()
    .replace(/&amp;/g, 'and')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
}

/** Anchor a key to the Methodology section that explains it. */
const METRIC_ANCHOR = {
  // Returns
  cagr_1y: 'How a rating is driven',
  cagr_3y: 'How a rating is driven',
  cagr_5y: 'How a rating is driven',
  rolling_consistency: 'How a rating is driven',
  alpha_3y: 'The pillars',
  information_ratio: 'The pillars',
  // Risk
  sharpe_3y: 'The pillars',
  sortino_3y: 'The pillars',
  volatility_3y: 'The pillars',
  max_drawdown: 'The pillars',
  calmar: 'The pillars',
  ulcer_index: 'The pillars',
  beta_3y: 'The pillars',
  // Cost & structure
  ter_percent: 'Category weights',
  aum_crores: 'Category weights',
  top10_concentration: 'Forced distribution',
  // Tier / rating
  tier: 'What the quality tier is',
  tier_score: 'What the quality tier is',
  tier_display: 'What the quality tier is',
  composite_score: 'Badge & threshold bands',
}

/** The Methodology anchor id for a metric key, or null when there is no entry. */
export function metricAnchor(metricKey) {
  const title = METRIC_ANCHOR[String(metricKey)]
  return title ? sectionSlug(title) : null
}

/** A `/methodology#anchor` href for a metric, or the bare page when unmapped. */
export function metricHelpHref(metricKey) {
  const anchor = metricAnchor(metricKey)
  return anchor ? `/methodology#${anchor}` : '/methodology'
}

export const METRIC_HELP_KEYS = Object.keys(METRIC_ANCHOR)
