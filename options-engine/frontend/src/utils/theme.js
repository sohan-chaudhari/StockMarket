/**
 * theme — the JS mirror of the CSS custom properties (TB-04).
 *
 * Why a mirror exists at all: **`var()` does not resolve in an SVG presentation
 * attribute.** `<Line stroke="var(--instrument-call)">` renders nothing, because
 * `stroke`/`fill` on a recharts/SVG element are attributes, not CSS declarations,
 * and custom-property substitution does not apply to attributes. So every chart
 * series in this app currently carries a **hardcoded literal** — which is exactly
 * how a series colour silently drifts away from the token that everything else
 * uses.
 *
 * This module is the single place those literals live, and `theme.test.js` asserts
 * it matches `src/index.css` token-for-token. If someone changes a token, the test
 * fails until the mirror is updated; the two can no longer disagree.
 *
 * Rules:
 *  - Inline styles and className CSS keep using `var(--token)` — do not use this
 *    module there (it would break theming and lose the cascade).
 *  - Use this ONLY where a CSS variable cannot work: recharts `stroke`/`fill`/
 *    `stopColor`, canvas, and string-concatenated hex alpha (`${color}24`).
 */

/** Chart + SVG colours. Values must equal the tokens in src/index.css. */
export const colors = {
  // Surfaces
  page: '#0A0A0A',
  panel: '#131313',
  raised: '#1A1A1A',
  elevated: '#1A1A1A',
  border: 'rgba(148, 163, 184, 0.08)',

  // Text
  textPrimary: '#E5E7EB',
  textSecondary: '#94A3B8',
  textMuted: '#8A9CB5',
  textValue: '#E2E8F0',

  // System accent (fills/borders) and its readable text form
  accent: '#4A7FB3',
  accentLight: '#7BA8D0',

  // Signal direction — the only gain/loss vocabulary
  bullish: '#5CD68A',
  bearish: '#E89191',
  neutral: '#8A9CB5',
  warn: '#C9B473',

  // Instrument identity (D-02) — never merge with signal colours
  call: '#4FD1C5',
  put: '#DD6B20',
}

/**
 * Sign → colour, for charts. Zero is neutral (a flat bar must not read as a gain).
 * `zeroColor` is configurable because a few charts show a signed zero baseline.
 */
export function semanticColor(value, { zeroColor = colors.neutral } = {}) {
  if (value == null || Number.isNaN(Number(value))) return colors.neutral
  const n = Number(value)
  if (n > 0) return colors.bullish
  if (n < 0) return colors.bearish
  return zeroColor
}

/** Instrument side → colour. Anything that is not a PE is treated as a CE. */
export function instrumentColor(optionType) {
  return optionType === 'PE' ? colors.put : colors.call
}

/**
 * Translucent variant for chart fills, where the reference pattern is a low-alpha
 * wash behind a solid stroke. `alpha` is 0-1.
 */
export function withAlpha(hex, alpha) {
  const m = /^#([0-9a-f]{6})$/i.exec(String(hex))
  if (!m) return hex
  const int = parseInt(m[1], 16)
  const r = (int >> 16) & 255
  const g = (int >> 8) & 255
  const b = int & 255
  return `rgba(${r}, ${g}, ${b}, ${alpha})`
}

/**
 * Chart axis/grid styling, shared so every chart's grid reads the same weight.
 * Values mirror `.recharts-cartesian-grid line` intent rather than a token.
 */
export const chartAxis = {
  stroke: 'rgba(148, 163, 184, 0.08)',
  tickFill: colors.textMuted,
  tickSize: 11,
  strokeDasharray: '3 3',
}
