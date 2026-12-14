/**
 * format — the shared number formatter (TB-04).
 *
 * Why this exists: the audit counted **215 `toFixed()` and 49
 * `toLocaleString('en-IN')` call sites**, each deciding its own decimals, sign
 * handling and grouping. The visible consequence is that the same quantity can
 * print three ways on one screen ("12.5", "12.50", "12.5%").
 *
 * The hard constraint for this module is **identical output**: it is a
 * consolidation, not a reformat. Every function below reproduces a convention
 * that already shipped somewhere in the app, so migrating a call site is a no-op
 * on screen (and `format.test.js` pins the exact strings).
 *
 * Conventions, stated once:
 *  - Missing (`null`/`undefined`/`NaN`) renders `—` (em dash). Never `0`, never
 *    a bare `--`: audit rule 10.3.8, "missing is not zero".
 *  - Indian digit grouping via `en-IN` (1,23,456 not 123,456).
 *  - Signs are explicit only where the caller asks (`signed`), so an absolute
 *    value never gains a `+`.
 *  - Greeks default to 2dp; gamma is routinely two orders of magnitude smaller
 *    and asks for 4.
 */

const EM_DASH = '—'

const isNil = (v) => v == null || (typeof v === 'number' && Number.isNaN(v))

/** Raw number with Indian grouping (`1,23,456`). `decimals` defaults to 0. */
export function fmtNum(v, decimals = 0) {
  if (isNil(v)) return EM_DASH
  const n = Number(v)
  if (Number.isNaN(n)) return EM_DASH
  return n.toLocaleString('en-IN', { minimumFractionDigits: decimals, maximumFractionDigits: decimals })
}

/** Rupee amount with Indian grouping: `₹1,23,456.78`. */
export function fmtInr(v, decimals = 2) {
  if (isNil(v)) return EM_DASH
  const n = Number(v)
  if (Number.isNaN(n)) return EM_DASH
  return `₹${fmtNum(n, decimals)}`
}

/**
 * Percentage. `signed: true` prefixes `+` for gains (never for zero), matching
 * the direction convention used by the chain's OI-change column and the P&L tiles.
 */
export function fmtPct(v, { decimals = 2, signed = false } = {}) {
  if (isNil(v)) return EM_DASH
  const n = Number(v)
  if (Number.isNaN(n)) return EM_DASH
  const body = `${n.toFixed(decimals)}%`
  return signed && n > 0 ? `+${body}` : body
}

/** Signed number with grouping, e.g. `+1,23,456` / `-1,23,456`. */
export function fmtSigned(v, decimals = 0) {
  if (isNil(v)) return EM_DASH
  const n = Number(v)
  if (Number.isNaN(n)) return EM_DASH
  const body = Math.abs(n).toLocaleString('en-IN', { minimumFractionDigits: decimals, maximumFractionDigits: decimals })
  return `${n < 0 ? '-' : '+'}${body}`
}

/**
 * Crore figure from raw rupees — the Greek exposure convention
 * (`-12345678` → `-1.23 Cr`). Kept identical to the existing `fmtCr` so the four
 * Greek pages do not change by a single character.
 */
export function fmtCr(v, decimals = 2) {
  if (isNil(v)) return EM_DASH
  const n = Number(v)
  if (Number.isNaN(n)) return EM_DASH
  return `${(n / 10000000).toFixed(decimals)} Cr`
}

/**
 * Compact Indian magnitude with a unit suffix, for OI/volume cells:
 * ``1250000` → `12.5L`, `12500000` → `1.25Cr`. Uses L/Cr (the units an Indian
 * options desk quotes), not K/M.
 */
export function fmtCompact(v, decimals = 2) {
  if (isNil(v)) return EM_DASH
  const n = Number(v)
  if (Number.isNaN(n)) return EM_DASH
  const abs = Math.abs(n)
  const sign = n < 0 ? '-' : ''
  if (abs >= 10000000) return `${sign}${(abs / 10000000).toFixed(decimals)}Cr`
  if (abs >= 100000) return `${sign}${(abs / 100000).toFixed(decimals)}L`
  if (abs >= 1000) return `${sign}${(abs / 1000).toFixed(1)}K`
  return `${sign}${abs.toFixed(0)}`
}

/** A greek value: 2dp by default, 4dp for gamma. Em dash when missing. */
export function fmtGreek(v, decimals = 2) {
  if (isNil(v)) return EM_DASH
  const n = Number(v)
  if (Number.isNaN(n)) return EM_DASH
  return n.toFixed(decimals)
}

/** Price with the app's 2dp convention (option premiums, spot). */
export function fmtPrice(v, decimals = 2) {
  if (isNil(v)) return EM_DASH
  const n = Number(v)
  if (Number.isNaN(n)) return EM_DASH
  return fmtNum(n, decimals)
}

/** Probability of profit: `54.2%`. */
export function fmtPop(v) {
  return fmtPct(v, { decimals: 1 })
}

export { EM_DASH }
