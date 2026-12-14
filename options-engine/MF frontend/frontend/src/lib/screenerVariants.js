/**
 * screenerVariants — pure, framework-free helpers for the Screener:
 * plan/option-variant detection and "one row per fund" collapsing.
 *
 * The active canonical universe contains ~4 rows per fund name (Direct/Regular
 * × Growth/IDCW). These helpers pick a single canonical row per fund while
 * letting the caller show every variant on demand. No data is fabricated —
 * only existing rows are selected.
 */

export const CAP_KEYS = ['cap_bucket', 'market_cap', 'market_cap_category', 'cap_segment', 'cap_type']
export const SIP_KEYS = ['minimum_sip_amount', 'min_sip', 'minimum_sip']

export function planOf(fund) {
  const pt = fund?.plan_type
  if (pt) {
    const s = String(pt)
    if (/direct/i.test(s)) return 'Direct'
    if (/regular/i.test(s)) return 'Regular'
    return s
  }
  if (fund?.is_direct === true) return 'Direct'
  if (fund?.is_direct === false) return 'Regular'
  const name = String(fund?.scheme_name || '')
  if (/direct/i.test(name)) return 'Direct'
  if (/regular/i.test(name)) return 'Regular'
  return null
}

export function capOf(fund) {
  for (const k of CAP_KEYS) {
    const v = fund?.[k]
    if (v != null && v !== '') return v
  }
  return null
}

export function sipOf(fund) {
  for (const k of SIP_KEYS) {
    const v = fund?.[k]
    if (v != null && v !== '') return v
  }
  return null
}

/** Group key for variant collapse: the fund name without plan/option suffixes. */
export function normalizeFundName(name) {
  return String(name || '')
    .toLowerCase()
    .replace(/\s*[-–—]\s*(direct|regular)\s+plan.*$/i, '')
    .replace(/\s*[-–—]\s*(growth|idcw|dividend|bonus|payout|reinvestment).*$/i, '')
    .replace(/\s*\((idcw|dividend|bonus)[^)]*\)/i, '')
    .replace(/\s+/g, ' ')
    .trim()
}

export function isGrowthVariant(f) {
  const n = String(f?.scheme_name || '')
  if (/\bidcw\b|dividend|payout|bonus|reinvestment/i.test(n)) return 0
  if (/growth/i.test(n)) return 1
  return 0.5
}

/** Prefer Direct > Regular, then Growth > IDCW, then the higher quality score
 * (certified tier_score when present, else the legacy composite). */
export function variantRank(f) {
  const plan = planOf(f) === 'Direct' ? 2 : planOf(f) === 'Regular' ? 1 : 0
  const score = f?.tier_score ?? f?.composite_score
  const s = score == null || score === '' ? null : Number(score)
  return plan * 1000 + isGrowthVariant(f) * 100 + (s == null || !Number.isFinite(s) ? 0 : s / 100)
}

export function enrichFund(f) {
  return {
    ...f,
    _plan: planOf(f),
    _cap: capOf(f),
    _sip: sipOf(f),
    _norm: normalizeFundName(f.scheme_name),
  }
}

/** Collapse to one canonical row per fund name (keeps the best-ranked variant). */
export function collapseVariants(list) {
  const best = new Map()
  for (const f of list) {
    const cur = best.get(f._norm)
    if (!cur || variantRank(f) > variantRank(cur)) best.set(f._norm, f)
  }
  return [...best.values()]
}
