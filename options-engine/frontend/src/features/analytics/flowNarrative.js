import { flowBuildupTone } from './lexicon'

// Pure synthesis for the Flow & Buildup workspace's top narrative. Reads
// ONLY fields already fetched by FlowSection (flow), OIHeatmapSection
// (oiHeatmap), and FiiDiiSection (fiiDii) — all three already live in the
// shared analyticsStore once their pages mount. No new backend calls.
//
// This is also the workspace redesign's first real "Relationship Layer"
// implementation: rather than each page stating its own signal in
// isolation, this cross-checks whether OI Heatmap's buildup scan and
// FII/DII's institutional cash flow AGREE or DISAGREE with Flow's
// options-implied buildup direction — the protocol's "every metric should
// either support or challenge another metric" requirement, done with
// already-computed booleans, not invented data.
export function buildFlowNarrative(flow, oiHeatmap, fiiDii) {
  if (!flow) return null

  const pcr = flow.pcr?.pcr
  const walls = flow.walls || {}
  const tone = flowBuildupTone(flow.buildup)

  const headline = pcr != null
    ? `${flow.buildup ? flow.buildup.replace(/_/g, ' ') : 'Neutral'} buildup — PCR ${pcr.toFixed(2)}.`
    : `${flow.buildup ? flow.buildup.replace(/_/g, ' ') : 'Neutral'} buildup.`

  const watch = walls.nearest_support?.strike != null && walls.nearest_resistance?.strike != null
    ? `Support ${walls.nearest_support.strike}, resistance ${walls.nearest_resistance.strike} — the nearest OI-implied levels.`
    : null

  // Relationship check #1: does the full-chain OI buildup scan (same
  // bullish/bearish definition OIHeatmapSection uses for its own SignalBadge)
  // agree with Flow's aggregate buildup direction?
  let confirms = null
  if (oiHeatmap?.strikes?.length && tone !== 'neutral') {
    const bullishSides = oiHeatmap.strikes.filter(s => s.call_buildup === 'SHORT_COVERING' || s.put_buildup === 'LONG_BUILDUP').length
    const bearishSides = oiHeatmap.strikes.filter(s => s.call_buildup === 'LONG_BUILDUP' || s.put_buildup === 'SHORT_COVERING').length
    const oiTone = bullishSides > bearishSides ? 'bullish' : bearishSides > bullishSides ? 'bearish' : 'neutral'
    if (oiTone !== 'neutral') {
      confirms = oiTone === tone
        ? `OI Heatmap's strike-by-strike buildup scan (${bullishSides}↑ / ${bearishSides}↓) agrees with this bias.`
        : `OI Heatmap's strike-by-strike buildup scan (${bullishSides}↑ / ${bearishSides}↓) leans the OPPOSITE way — treat this as a lower-conviction, mixed signal.`
    }
  }

  // Relationship check #2: does institutional CASH-market flow (a different
  // asset class entirely) corroborate the options-implied bias, or diverge
  // from it? FII is used as the more market-moving of the two flows, same
  // emphasis FiiDiiSection's own narrative gives it.
  let institutional = null
  const latestFlow = fiiDii?.history?.[0]
  if (latestFlow && tone !== 'neutral') {
    const fiiNet = Number(latestFlow.fii_net) || 0
    const fiiTone = fiiNet >= 0 ? 'bullish' : 'bearish'
    institutional = fiiTone === tone
      ? `Institutional cash flow (FII ₹${fiiNet} Cr) is aligned with this options-implied bias.`
      : `Institutional cash flow (FII ₹${fiiNet} Cr) is diverging from the options-implied bias — worth treating cautiously.`
  }

  return { headline, tone, watch, confirms, institutional }
}
