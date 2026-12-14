/**
 * tier — the single vocabulary for the certified quality tier across the app.
 *
 * `tier` / `tier_display` values are: `Top`, `Good`, `Weak`, `AVOID`,
 * `INSUFFICIENT_DATA` (the engine's `Average` band is folded into `Weak` for
 * display by the backend). Every surface must use these maps so the same tier
 * never shows a different colour on different pages.
 */

export const TIER_VARIANT = {
  Top: 'green',
  Good: 'blue',
  Weak: 'red',
  AVOID: 'red',
  Average: 'amber',
  INSUFFICIENT_DATA: 'default',
}

export const TIER_COLOR = {
  Top: '#7FE0A6',
  Good: '#7BA8D0',
  Weak: '#E89191',
  AVOID: '#E89191',
  Average: '#C9B473',
  INSUFFICIENT_DATA: '#8A9CB5',
}

/** Badge variant for a tier value (defaults to `default`). */
export const tierVariant = (t) => TIER_VARIANT[t] || 'default'

/** Hex text colour for a tier value. */
export const tierColor = (t) => TIER_COLOR[t] || TIER_COLOR.INSUFFICIENT_DATA

/** Compact display label for a tier (full value available via tooltips). */
export const tierShort = (t) =>
  (t === 'INSUFFICIENT_DATA' ? 'N/A' : t === 'AVOID' ? 'Avoid' : t)
