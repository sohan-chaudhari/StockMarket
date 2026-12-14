/**
 * Deterministic client-side mirror of
 * ``app.quant.action_guidance.build_action_guidance`` (MASTER_PLAN Phase F).
 *
 * Kept in a plain module (no component exports) so it can be reused by the
 * recommendations and portfolio surfaces without breaking fast-refresh.
 * No value is invented — missing inputs are simply omitted from the reasoning.
 */

function meanMomentumPercentile(fund) {
  const snap = fund?.percentile_snapshot || {}
  const vals = Object.entries(snap)
    .filter(([k, v]) => String(k).toLowerCase().includes('momentum') && v != null)
    .map(([, v]) => Number(v))
    .filter(Number.isFinite)
  return vals.length ? vals.reduce((a, b) => a + b, 0) / vals.length : null
}

function qualityBand(fund) {
  // The certified tier is the only quality statement (ADR-033/044). We do NOT
  // derive a tier from the retired composite score — that would invent a tier.
  return fund?.tier_display || fund?.tier || null
}

export function deriveAction(fund = {}) {
  const tierDisplay = qualityBand(fund)
  const closureFlag = fund.closure_flag || fund.closure_risk?.flag || null
  const ter = fund.ter_percent
  const momentum = meanMomentumPercentile(fund)
  const tierScore = fund.tier_score

  let action
  const reasons = []
  if (closureFlag === 'AT_RISK') {
    reasons.push('closure-risk model flags the fund as at risk of winding up')
    action = 'EXIT'
  } else if (tierDisplay === 'AVOID' || tierDisplay === 'Weak') {
    reasons.push(`quality ${tierDisplay} fails the category screen`)
    action = 'EXIT'
  } else if (closureFlag === 'WATCH') {
    reasons.push('closure-risk model places the fund on watch')
    action = 'PAUSE'
  } else if (tierDisplay === 'INSUFFICIENT_DATA') {
    reasons.push('quality tier is not certified for this fund')
    action = 'PAUSE'
  } else if (momentum != null && momentum < 25) {
    reasons.push(`momentum is in the bottom quartile (${Math.round(momentum)}th pct)`)
    action = 'PAUSE'
  } else if (ter != null && Number(ter) >= 1.5 && tierDisplay !== 'Top') {
    reasons.push(`cost is a drag at ${Number(ter).toFixed(2)}% with a sub-Top tier`)
    action = 'PAUSE'
  } else {
    if (tierDisplay) reasons.push(`quality ${tierDisplay} clears the screen`)
    if (ter != null && Number(ter) < 1.5) reasons.push(`cost is contained at ${Number(ter).toFixed(2)}%`)
    if (momentum != null) reasons.push(`momentum holds at the ${Math.round(momentum)}th pct`)
    if (!reasons.length) reasons.push('no tier, closure, momentum or cost red flags')
    action = 'START'
  }

  const lead = action === 'START' ? 'Start — add systematically.'
    : action === 'PAUSE' ? 'Pause — hold existing units, stop fresh inflows.'
      : 'Exit — review for replacement.'

  const factors = {}
  if (tierDisplay) factors.tier = tierDisplay
  if (closureFlag) factors.closure_flag = closureFlag
  if (momentum != null) factors.momentum_percentile = Math.round(momentum)
  if (ter != null) factors.ter_percent = Number(ter)
  if (tierScore != null) factors.tier_score = Number(tierScore)

  return {
    action,
    why: `${lead} Why: ${reasons.join('; ')}.${action === 'EXIT' ? ' Confirm exit load / tax before switching.' : ''}`,
    factors,
    cost_note: ter != null ? `Expense ratio ${Number(ter).toFixed(2)}%.` : 'Expense ratio unavailable — cost not factored.',
    tax_note: null,
  }
}
