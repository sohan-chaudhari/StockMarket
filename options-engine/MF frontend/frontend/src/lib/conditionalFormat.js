/**
 * conditionalFormat.js — direction-aware, theme-driven cell colouring helpers.
 *
 * Every helper is null-safe: a null / undefined / non-finite value always
 * returns the neutral cell (never a fabricated signal). All colours are drawn
 * from the central `theme` so data cells match the charts exactly.
 *
 * @typedef {{ bg: string, fg: string, color: string }} CellStyle
 */
import { theme } from './theme'
import { clamp, toNum } from './format'

/** Neutral cell used whenever a value is missing. */
export const NEUTRAL_CELL = Object.freeze({
  bg: 'rgba(148,163,184,0.06)',
  fg: theme.text.muted,
  color: theme.text.muted,
})

/** Readable foreground for a base colour, falling back to primary text. */
const LIGHT_BY_BASE = {
  [theme.positive.base]: theme.positive.light,
  [theme.negative.base]: theme.negative.light,
  [theme.accent.base]: theme.accent.light,
  [theme.info.base]: theme.info.light,
  [theme.warning.base]: theme.warning.light,
  [theme.purple.base]: theme.purple.light,
}

function fgFor(color) {
  return LIGHT_BY_BASE[color] || theme.text.primary
}

/** Alpha-blend a #rgb / #rrggbb colour; passes non-hex inputs through. */
export function alpha(color, a) {
  if (typeof color !== 'string' || !color.startsWith('#')) return color
  const h = color.slice(1)
  const full = h.length === 3 ? h.split('').map((c) => c + c).join('') : h
  if (full.length !== 6) return color
  const n = parseInt(full, 16)
  if (!Number.isFinite(n)) return color
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`
}

function style(color, intensity) {
  return { bg: alpha(color, intensity), fg: fgFor(color), color }
}

/** Worst → best default scale used when no palette is supplied. */
const DEFAULT_SCALE = [theme.negative.base, theme.warning.base, theme.positive.base]

/**
 * Direction-aware cell colour.
 *
 * `value` is normalised into `[min, max]`; `direction` chooses which end is
 * "good". When the range is unknown the value is treated as mid-scale rather
 * than guessed. `palette` is ordered worst → best.
 *
 * @param {number|null|undefined} value
 * @param {object} [opts]
 * @param {'higher'|'lower'} [opts.direction='higher']
 * @param {number|null} [opts.min]
 * @param {number|null} [opts.max]
 * @param {string[]|null} [opts.palette]
 * @returns {CellStyle}
 */
export function cellColor(value, { direction = 'higher', min = null, max = null, palette = null } = {}) {
  const v = toNum(value)
  if (v == null) return { ...NEUTRAL_CELL }

  const scale = Array.isArray(palette) && palette.length ? palette : DEFAULT_SCALE

  const lo = toNum(min)
  const hi = toNum(max)
  let t = 0.5
  if (lo != null && hi != null && hi > lo) t = (v - lo) / (hi - lo)
  else if (lo != null && hi == null && v > lo) t = 0.75
  else if (hi != null && lo == null && v < hi) t = 0.25
  t = clamp(t, 0, 1)
  if (direction === 'lower') t = 1 - t

  const idx = Math.min(scale.length - 1, Math.floor(t * scale.length))
  return style(scale[idx], 0.14 + 0.14 * t)
}

const QUARTILE_BASE = {
  1: theme.positive.base,
  2: theme.accent.base,
  3: theme.warning.base,
  4: theme.negative.base,
}

/**
 * Quartile colour from a percentile on a 0–100 scale.
 * Q1 (best) is green → Q4 (worst) is red. Pass `higherIsBetter: false` when a
 * high percentile is undesirable (e.g. drawdown, expense ratio).
 *
 * @param {number|null|undefined} percentile
 * @param {object} [opts]
 * @param {boolean} [opts.higherIsBetter=true]
 * @returns {CellStyle & { quartile: 1|2|3|4|null }}
 */
export function quartileColor(percentile, { higherIsBetter = true } = {}) {
  const p = toNum(percentile)
  if (p == null) return { quartile: null, ...NEUTRAL_CELL }
  const q = higherIsBetter
    ? (p >= 75 ? 1 : p >= 50 ? 2 : p >= 25 ? 3 : 4)
    : (p < 25 ? 1 : p < 50 ? 2 : p < 75 ? 3 : 4)
  return { quartile: q, ...style(QUARTILE_BASE[q], 0.18) }
}

/**
 * Sign-aware cell: positive → green, negative → red, zero → neutral.
 *
 * @param {number|null|undefined} value
 * @param {object} [opts]
 * @param {CellStyle} [opts.zero] Override for exactly-zero values.
 * @returns {CellStyle}
 */
export function semanticCell(value, { zero = null } = {}) {
  const v = toNum(value)
  if (v == null) return { ...NEUTRAL_CELL }
  if (v > 0) return style(theme.positive.base, 0.16)
  if (v < 0) return style(theme.negative.base, 0.16)
  return zero || { bg: 'rgba(255,255,255,0.04)', fg: theme.text.muted, color: theme.text.muted }
}
