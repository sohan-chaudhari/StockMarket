import { computeWalls } from './greekUtils'

// Pure synthesis of the Dealer Intelligence workspace's top narrative —
// deliberately reads ONLY fields already computed by DealerPositioningSection
// (dp) and GammaExposureSection (gex), both of which populate the shared
// analyticsStore once mounted. No new backend calls, no invented numbers:
// every clause below traces to a field the underlying pages already render
// as a bare metric — this function's only job is to connect them into prose
// (the "why"/"watch"/"invalidated if" framing the workspace redesign calls
// for), not to compute anything new.
//
// Deliberately does NOT restate dp.explainability.summary (already shown
// verbatim in DealerPositioningSection's own InsightBanner below this banner
// in the workspace) — the "why" here is gamma-hedging-mechanics framing,
// a different angle on the same underlying regime, so a trader reading both
// gets two distinct, non-repeating pieces of context rather than the same
// sentence twice.
export function buildDealerNarrative(dp, gex) {
  if (!dp || !gex) return null

  const regime = gex.gamma_regime
  const agg = gex.aggregate || {}
  const flip = gex.gamma_flip || {}
  const rows = (gex.gex_profile || []).map(p => ({ strike: p.strike, call: p.call_gex || 0, put: p.put_gex || 0 }))
  const { callWall, putWall } = computeWalls(rows)

  const tone = dp.signal === 'BULLISH' ? 'bullish' : dp.signal === 'BEARISH' ? 'bearish' : 'neutral'

  const headline = dp.ifs != null && dp.confidence != null
    ? `${dp.signal || 'NEUTRAL'} dealer bias — IFS ${dp.ifs.toFixed(1)} at ${dp.confidence.toFixed(0)}% confidence.`
    : `${dp.signal || 'NEUTRAL'} dealer bias.`

  let why = 'Gamma exposure data is still loading.'
  if (regime === 'SHORT_GAMMA') {
    why = 'Dealers are net short gamma, so their hedging flow AMPLIFIES moves in both directions right now — expect sharper follow-through once price breaks a level.'
  } else if (regime === 'LONG_GAMMA') {
    why = 'Dealers are net long gamma, so their hedging flow DAMPENS moves — expect price to gravitate back toward the wall range rather than trend.'
  } else if (regime) {
    why = "Gamma exposure is balanced, so dealer hedging isn't adding a strong directional bias either way right now."
  }

  const watch = callWall != null && putWall != null
    ? `Call wall ${callWall} and put wall ${putWall} are the nearest dealer-hedging pressure points.`
    : null

  const flipZone = flip.nearest_flip_above ?? flip.nearest_flip_below
  const invalidates = flipZone != null
    ? `A move through the gamma flip near ${flipZone} would flip the regime away from ${regime} and change this thesis.`
    : null

  return { headline, why, watch, invalidates, tone }
}
