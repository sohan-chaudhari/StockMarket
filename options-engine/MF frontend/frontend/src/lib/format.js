/**
 * Financial / numeric formatting helpers shared by all visualizations.
 * JetBrains-Mono numerals, sign prefixes, Indian numbering.
 */

export function formatPct(value, digits = 2) {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—'
  const prefix = value > 0 ? '+' : ''
  return `${prefix}${value.toFixed(digits)}%`
}

export function formatSigned(value, digits = 2, suffix = '') {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—'
  const prefix = value > 0 ? '+' : ''
  return `${prefix}${value.toFixed(digits)}${suffix}`
}

export function formatNum(value, digits = 2) {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—'
  return value.toFixed(digits)
}

export function formatINR(value, digits = 2) {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—'
  return '₹' + value.toLocaleString('en-IN', { minimumFractionDigits: digits, maximumFractionDigits: digits })
}

export function formatCompact(value) {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—'
  const abs = Math.abs(value)
  if (abs >= 1e7) return `${(value / 1e7).toFixed(2)} Cr`
  if (abs >= 1e5) return `${(value / 1e5).toFixed(2)} L`
  if (abs >= 1e3) return `${(value / 1e3).toFixed(1)}K`
  return value.toFixed(0)
}

/** AUM helper: backend gives ₹ crore. */
export function formatCrores(value) {
  if (value === null || value === undefined || !Number.isFinite(value)) return '-'
  if (value >= 1e5) return `₹${(value / 1e5).toFixed(2)} L Cr`
  if (value >= 1e3) return `₹${(value / 1e3).toFixed(2)}K Cr`
  return `₹${value.toFixed(0)} Cr`
}

/** Crores value without the ₹/Cr affixes (the unit is shown once in the column header). */
export function formatCroresNumber(value) {
  if (value === null || value === undefined || !Number.isFinite(value)) return null
  if (value >= 1e5) return `${(value / 1e5).toFixed(2)} L`
  if (value >= 1e3) return `${(value / 1e3).toFixed(2)}K`
  return value.toFixed(0)
}

export function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value))
}

export function toNum(value) {
  if (value === null || value === undefined || value === '') return null
  const n = typeof value === 'string' ? parseFloat(value) : value
  return Number.isFinite(n) ? n : null
}

/** Indian-grouped number (12,34,567) with no currency symbol. */
export function formatIndian(value, digits = 0) {
  if (value === null || value === undefined || !Number.isFinite(Number(value))) return '—'
  return Number(value).toLocaleString('en-IN', {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  })
}

const _ONES = ['', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine',
  'Ten', 'Eleven', 'Twelve', 'Thirteen', 'Fourteen', 'Fifteen', 'Sixteen', 'Seventeen',
  'Eighteen', 'Nineteen']
const _TENS = ['', '', 'Twenty', 'Thirty', 'Forty', 'Fifty', 'Sixty', 'Seventy', 'Eighty', 'Ninety']

function _twoDigits(n) {
  if (n < 20) return _ONES[n]
  const t = Math.floor(n / 10)
  const o = n % 10
  return _TENS[t] + (o ? ` ${_ONES[o]}` : '')
}

function _threeDigits(n) {
  const h = Math.floor(n / 100)
  const r = n % 100
  return `${h ? `${_ONES[h]} Hundred${r ? ' ' : ''}` : ''}${r ? _twoDigits(r) : ''}`
}

/** Indian numbering in words, e.g. 25000 -> "Twenty Five Thousand Rupees". */
export function formatINRWords(value) {
  const n = Math.floor(Number(value))
  if (!Number.isFinite(n) || n < 0) return ''
  if (n === 0) return 'Zero Rupees'
  if (n >= 100000000000) return `${formatIndian(n)} Rupees`  // >= 1000 crore: numerals only

  const crore = Math.floor(n / 10000000)
  const lakh = Math.floor((n % 10000000) / 100000)
  const thousand = Math.floor((n % 100000) / 1000)
  const rest = n % 1000
  const parts = []
  if (crore) parts.push(`${crore > 999 ? formatIndian(crore) : _threeDigits(crore)} Crore`)
  if (lakh) parts.push(`${_twoDigits(lakh)} Lakh`)
  if (thousand) parts.push(`${_twoDigits(thousand)} Thousand`)
  if (rest) parts.push(_threeDigits(rest))
  return `${parts.join(' ')} Rupees`
}

/**
 * Group a raw numeric string with Indian comma placement, as the user types.
 *
 * Kept in the format lib rather than inside a component so it can be unit-tested directly - the
 * grouping rules (25,00,000 not 2,500,000) are exactly the kind of thing that breaks silently.
 *
 * A field must be `type="text"` to hold this: a `type="number"` input cannot contain commas.
 */
export function groupIndian(raw) {
  const cleaned = String(raw ?? '').replace(/[^\d.]/g, '')
  const [whole, ...rest] = cleaned.split('.')
  const grouped = whole ? Number(whole).toLocaleString('en-IN') : ''
  if (rest.length === 0) return grouped
  // Preserve a trailing dot so the user can keep typing "42." without it being eaten.
  return `${grouped}.${rest.join('').slice(0, 4)}`
}
