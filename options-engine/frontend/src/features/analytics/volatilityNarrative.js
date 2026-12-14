// Pure synthesis for the Volatility Regime workspace's top narrative. Reads
// ONLY fields already fetched by IVAnalyticsSection (ivRank), VolSurfaceSection
// (volSurface), ExpectedMoveSection (expectedMove), and LiquiditySection
// (liquidity) — all four already live in the shared analyticsStore once
// their pages mount. No new backend calls.
//
// Relationship-layer check: does the IV LEVEL (historical percentile, from
// IV Analytics) agree with the term-structure SHAPE (contango vs. inverted,
// from Vol Surface)? An inverted term structure on top of an already-high
// percentile is corroborating evidence of acute event risk; an inverted
// term structure on a normal-percentile day is a standalone flag worth
// separate attention. Both are legitimate, distinct reads a trader would
// otherwise have to mentally cross-reference between two separate pages.
export function buildVolatilityNarrative(ivRank, volSurface, expectedMove, liquidity) {
  if (!ivRank) return null

  const tone = ivRank.is_high ? 'bearish' : ivRank.is_low ? 'bullish' : 'neutral'
  const levelText = ivRank.is_high ? 'Elevated IV' : ivRank.is_low ? 'Depressed IV' : 'Normal IV'
  const headline = ivRank.current_iv != null && ivRank.iv_percentile != null
    ? `${levelText} — ${ivRank.current_iv}% IV, ${Math.round(ivRank.iv_percentile)}th percentile.`
    : `${levelText}.`

  const regime = ivRank.iv_regime
  let why = null
  if (regime?.regime === 'IV_EXPANSION') {
    why = `IV is also expanding intraday (${regime.pct_change >= 0 ? '+' : ''}${Number(regime.pct_change).toFixed(1)}% over the last ${regime.window ?? 5} snapshots) — vols are actively repricing higher, not just historically elevated.`
  } else if (regime?.regime === 'IV_CRUSH') {
    why = `IV is also crushing intraday (${Number(regime.pct_change).toFixed(1)}% over the last ${regime.window ?? 5} snapshots) — vols are actively collapsing.`
  }

  // Term-structure cross-check — mirrors VolSurfaceSection's own near-vs-far
  // comparison, but frames it against the IV-percentile level rather than
  // restating VolSurfaceSection's own contango/inversion sentence verbatim.
  let termStructure = null
  const ts = volSurface?.term_structure
  if (ts && ts.length >= 2) {
    const sorted = [...ts].sort((a, b) => a.dte - b.dte)
    const near = sorted[0], far = sorted[sorted.length - 1]
    if (near.atm_iv != null && far.atm_iv != null) {
      const inverted = (near.atm_iv - far.atm_iv) > 0.3
      if (inverted && ivRank.is_high) {
        termStructure = 'This lines up with an inverted term structure — the market is pricing near-term event risk on top of an already-elevated IV level.'
      } else if (inverted && !ivRank.is_high) {
        termStructure = "Term structure is inverted even though IV isn't at a historical extreme — worth watching for an approaching event."
      } else if (!inverted && ivRank.is_high) {
        termStructure = "Term structure remains normal (contango) despite the elevated level — broadly higher vol, not a specific near-term catalyst."
      }
    }
  }

  const watch = expectedMove?.move_1sd != null && expectedMove?.spot
    ? `Options currently price a ±${Math.round(expectedMove.move_1sd)} point (±${((expectedMove.move_1sd / expectedMove.spot) * 100).toFixed(1)}%) move by ${expectedMove.expiry_date || 'expiry'} at 68% confidence.`
    : null

  let liquidityNote = null
  if (liquidity?.strikes?.length) {
    const withSpread = liquidity.strikes.filter(s => s.spread_pct != null)
    const avgSpread = withSpread.length ? withSpread.reduce((a, s) => a + s.spread_pct, 0) / withSpread.length : null
    if (avgSpread != null && avgSpread * 100 > 2) {
      liquidityNote = `Liquidity is thin (avg spread ${(avgSpread * 100).toFixed(2)}%) — expect wider slippage executing any view on this regime.`
    }
  }

  return { headline, tone, why, termStructure, watch, liquidityNote }
}
