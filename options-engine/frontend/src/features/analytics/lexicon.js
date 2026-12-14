// Central label/tone/tooltip vocabulary for terms repeated across analytics
// pages. Before this module, LONG_BUILDUP/SHORT_BUILDUP/SHORT_COVERING/
// LONG_UNWINDING/NEUTRAL tone mappings were independently duplicated in
// ChainAnalyticsSection, OIHeatmapSection, ScreenerSection, FuturesOiSection,
// and IntradayChartsSection — always the same semantics, occasionally
// spelled differently (raw hex vs. tone string). One source of truth here;
// pages import what they need instead of re-declaring it.
//
// tone values match SignalBadge's TONE_COLORS keys ('bullish'|'bearish'|
// 'neutral'|'warn') — the signal-direction axis, not instrument-side color.

export const BUILDUP = {
  LONG_BUILDUP: {
    label: 'Long Buildup', tone: 'bullish',
    tooltip: 'Price up + OI up — fresh long positions being added.',
  },
  SHORT_COVERING: {
    label: 'Short Covering', tone: 'bullish',
    tooltip: 'Price up + OI down — shorts closing out, a bullish reversal signal.',
  },
  SHORT_BUILDUP: {
    label: 'Short Buildup', tone: 'bearish',
    tooltip: 'Price down + OI up — fresh short positions being added.',
  },
  LONG_UNWINDING: {
    label: 'Long Unwinding', tone: 'bearish',
    tooltip: 'Price down + OI down — longs closing out, a bearish reversal signal.',
  },
  NEUTRAL: {
    label: 'Neutral', tone: 'neutral',
    tooltip: 'No significant price/OI buildup pattern.',
  },
}

export function buildupLabel(code) {
  return BUILDUP[code]?.label ?? '--'
}

export function buildupTone(code) {
  return BUILDUP[code]?.tone ?? 'neutral'
}

export function buildupTooltip(code) {
  return BUILDUP[code]?.tooltip ?? ''
}

// Separate from BUILDUP above: this is the whole-chain AGGREGATE buildup
// classification Flow's backend engine returns (flow.buildup), a distinct
// code set from the per-strike call_buildup/put_buildup codes. FlowSection
// and IntradayChartsSection both import flowBuildupTone() from here rather
// than inlining their own copy of this 8-code bullish/bearish split.
export const FLOW_BUILDUP_TONE = {
  CALL_BUYING: 'bullish', FRESH_BUY: 'bullish', PUT_COVERING: 'bullish', SHORT_COVER: 'bullish',
  PUT_BUYING: 'bearish', FRESH_SELL: 'bearish', CALL_SELLING: 'bearish', PROFIT_BOOKING: 'bearish',
}

export function flowBuildupTone(code) {
  return FLOW_BUILDUP_TONE[code] ?? 'neutral'
}

export const MONEYNESS = {
  ITM: { label: 'ITM', color: 'var(--instrument-call, #4FD1C5)' },
  ATM: { label: 'ATM', color: 'var(--signal-warn, #C9B473)' },
  OTM: { label: 'OTM', color: 'var(--signal-neutral, #64748B)' },
}

export function moneynessColor(code) {
  return MONEYNESS[code]?.color ?? '#94A3B8'
}
