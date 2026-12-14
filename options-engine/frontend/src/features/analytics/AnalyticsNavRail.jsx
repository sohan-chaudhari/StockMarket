// Each entry maps a URL slug to a label + function group. `ready: true`
// sections have a real component wired in AnalyticsDashboard.jsx; the rest
// render a "Coming soon" placeholder until their engine/API phase lands.
//
// `group` replaces the old flat 25-item list with 6 function groups
// mirroring how a trader's day actually flows (scan -> positioning -> flow
// -> vol -> chain/screen -> trade -> tools) — the #1 finding of the
// institutional UX audit: a flat peer-list of 25 items has no hierarchy of
// importance and forces the user to remember which of 25 links holds the
// answer. SECTIONS stays a flat exported array (AnalyticsDashboard.jsx
// depends on this exact shape for its breadcrumb lookup and prev/next
// keyboard nav) — AnalyticsTopBar.jsx derives its own grouped view from it.
//
// 2026-07-15: this file used to also export a default AnalyticsNavRail
// component -- a full left-sidebar nav (its own search box, group
// collapse/expand) that predated AnalyticsTopBar.jsx's horizontal-strip
// redesign. Confirmed via repo-wide grep that `<AnalyticsNavRail` had zero
// usages anywhere (only this SECTIONS export was ever imported) -- removed
// as dead code rather than left orphaned.
export const SECTIONS = [
  // Key Levels, Dealer Positioning, and the four Greeks (gex/dex/vex/charm)
  // are now one decision workspace — see DealerIntelligenceWorkspace.jsx.
  // They used to be 3 nav entries split across 2 groups (Key Levels alone
  // in an otherwise-empty "Overview" group); merging them here both fixes
  // that orphaned single-item group and reflects that all three already
  // read from the same GEX-derived data.
  { slug: 'dealer-intelligence', label: 'Dealer Intelligence', ready: true, group: 'Positioning' },
  // Flow, OI Heatmap, Intraday Charts, and FII/DII are now one decision
  // workspace — see FlowBuildupWorkspace.jsx. FII/DII used to be stranded
  // in "Tools" despite answering the same buildup/positioning question
  // from a different data source (cash-market flow vs. options OI).
  { slug: 'flow-buildup', label: 'Flow & Buildup', ready: true, group: 'Flow & OI' },
  { slug: 'futures-oi', label: 'Futures OI', ready: true, group: 'Flow & OI' },
  { slug: 'multi-strike-oi', label: 'Multi-Strike OI', ready: true, group: 'Flow & OI' },
  // IV Analytics, Vol Surface, Expected Move, and Liquidity Map are now one
  // decision workspace — see VolatilityRegimeWorkspace.jsx. Liquidity used
  // to be stranded in "Chain & Screen" despite pricing off the same IV
  // surface as the other three (it answers "can I execute a view on this
  // vol regime efficiently," not a chain-browsing question).
  { slug: 'volatility-regime', label: 'Volatility Regime', ready: true, group: 'Volatility' },
  { slug: 'chain', label: 'Option Chain', ready: true, group: 'Chain & Screen' },
  { slug: 'screener', label: 'Options Screener', ready: true, group: 'Chain & Screen' },
  { slug: 'technical-signals', label: 'Technical Signals', ready: true, group: 'Chain & Screen' },
  { slug: 'strategy-builder', label: 'Strategy Builder (incl. POP)', ready: true, group: 'Trade' },
  { slug: 'strategy-wizard', label: 'Strategy Wizard', ready: true, group: 'Trade' },
  { slug: 'multi-straddle', label: 'Multi Straddle/Strangle', ready: true, group: 'Trade' },
  { slug: 'drafts', label: 'My Drafts', ready: true, group: 'Trade' },
  { slug: 'watchlist', label: 'Watchlist', ready: true, group: 'Tools' },
  { slug: 'expiry-calendar', label: 'Expiry Calendar', ready: true, group: 'Tools' },
]
