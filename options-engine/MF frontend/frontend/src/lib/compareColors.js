/**
 * compareColors — one colour per fund, shared by every visual on the Compare
 * page, assigned by the **pinned order** so a fund keeps the same colour in the
 * hero, the dot-strips, the growth lines and the underwater chart.
 *
 * Palette derived from the IBM Carbon categorical sequence (light-end shades for
 * a dark surface); each hue clears the WCAG 2.2 SC 1.4.11 3:1 non-text contrast
 * ratio against #0B0B0B / #131313. Context series (category average, benchmark)
 * are always grey and drawn last — see compareTheme.
 */

export const COMPARE_PALETTE = [
  '#33b1ff', // cyan 40
  '#be95ff', // purple 40
  '#08bdba', // teal 40
  '#ee538b', // magenta 50
  '#ff832b', // orange 40
]

export const CONTEXT_COLOR = '#94A3B8'
export const BENCHMARK_COLOR = '#64748B'

/** Colour for the fund at position `index` in the pinned order. */
export function fundColor(index) {
  if (index == null || index < 0) return CONTEXT_COLOR
  return COMPARE_PALETTE[index % COMPARE_PALETTE.length]
}

/** Build an ordered list of {code, name, color} from the fund list + pins. */
export function orderFunds(funds, pinned) {
  const pins = funds.filter((f) => pinned?.has(String(f.scheme_code)))
  const rest = funds.filter((f) => !pinned?.has(String(f.scheme_code)))
  return [...pins, ...rest].map((f, i) => ({ ...f, color: fundColor(i), index: i }))
}

/** Assign a colour per scheme_code from an ordered fund list. */
export function colorMap(orderedFunds) {
  const map = {}
  orderedFunds.forEach((f) => { map[String(f.scheme_code)] = f.color })
  return map
}
