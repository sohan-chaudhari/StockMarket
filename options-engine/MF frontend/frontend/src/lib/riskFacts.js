/**
 * riskFacts — turn a fund's own numbers into a *specific* risk statement (UX-043).
 *
 * The audit's evidence here is the FCA's behavioural research: the generic line "your capital is at
 * risk" is *"often seen as white noise"*, while warnings that state the **specific** risks, in plain
 * language and linked to further information, "improved participants' understanding of risk across
 * the board". A mutual-fund page that only carries the boilerplate disclaimer is therefore doing the
 * minimum, not the thing that works.
 *
 * This is deliberately **descriptive, not predictive**: every sentence restates something the fund has
 * already done (its concentration, its worst fall, its volatility) and says so. Nothing is projected,
 * and nothing is inferred that the data does not show.
 */

/** @returns {Array<{text: string, anchor: string}>} */
export function riskFacts(fund) {
  const m = fund?.metrics || {}
  const num = (v) => (v == null || !Number.isFinite(Number(v)) ? null : Number(v))
  const pct = (v, d = 1) => `${Math.abs(v).toFixed(d)}%`

  const out = []
  const top10 = num(m.top10_concentration)
  const dd = num(m.max_drawdown)
  const vol = num(m.volatility_3y)

  // Concentration — the risk a reader is least likely to infer from a returns column.
  if (top10 != null && top10 >= 50) {
    out.push({
      text: `Its ten largest holdings are ${pct(top10)} of the portfolio, so its result leans on a `
        + 'small number of companies.',
      anchor: 'forced-distribution',
    })
  }
  if (dd != null && Math.abs(dd) >= 20) {
    out.push({
      text: `It has fallen ${pct(dd)} from a peak during the period measured. A fall that size needs a `
        + 'larger gain than the fall itself to get back to even.',
      anchor: 'the-pillars',
    })
  }
  if (vol != null && Math.abs(vol) >= 0.18) {
    out.push({
      text: `Its annualised volatility is ${pct(vol * 100)} — swings of that size are within its normal `
        + 'behaviour, not a sign that something has gone wrong.',
      anchor: 'the-pillars',
    })
  }

  if (out.length === 0) {
    out.push({
      text: 'No single risk measure stands out for this fund on the data available — that is not the '
        + 'same as low risk.',
      anchor: 'the-pillars',
    })
  }
  return out
}

export default riskFacts
