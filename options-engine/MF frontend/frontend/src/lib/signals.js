/**
 * signals — non-colour carriers for direction and rank (UX-025).
 *
 * The audit found meaning that existed **only as colour**: the AMC table's CAGR cell was coloured by
 * sign with no sign in the text, and the Screener's quartile shading was explained by a hover-only
 * `title`. Colour alone fails WCAG 1.4.1 (Use of Colour) and is invisible to a screen reader.
 * These helpers give the same meaning a text form that can be rendered and announced.
 */

/** A signed percent from a fraction (0.1234 → "+12.3%"). Never colour-only. */
export function signedPct(fraction, digits = 1) {
  if (fraction == null || !Number.isFinite(Number(fraction))) return '—'
  const n = Number(fraction) * 100
  return `${n > 0 ? '+' : ''}${n.toFixed(digits)}%`
}

/** A visible arrow for a direction that would otherwise be colour-only. */
export function directionMark(kind) {
  if (kind === 'top') return '▲'
  if (kind === 'bottom') return '▼'
  return ''
}

/** The words a colour-only cell needs, for `aria-label`/`title`. */
export function directionLabel(kind) {
  if (kind === 'top') return 'top quartile'
  if (kind === 'bottom') return 'bottom quartile'
  return ''
}
