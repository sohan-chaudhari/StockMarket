/** Indian number formatting used everywhere a number is shown (always render inside .ui-mono). */

export function num(n: number, digits = 2) {
  return n.toLocaleString("en-IN", { minimumFractionDigits: digits, maximumFractionDigits: digits })
}

export function int(n: number) {
  return Math.round(n).toLocaleString("en-IN")
}

export function inr(n: number, digits = 2) {
  const sign = n < 0 ? "-" : ""
  return `${sign}₹${num(Math.abs(n), digits)}`
}

export function signedInr(n: number, digits = 2) {
  return `${n >= 0 ? "+" : "-"}₹${num(Math.abs(n), digits)}`
}

export function signed(n: number, digits = 2) {
  return `${n >= 0 ? "+" : ""}${num(n, digits)}`
}

export function pct(n: number, digits = 2) {
  return `${n >= 0 ? "+" : ""}${n.toFixed(digits)}%`
}

/** Open interest in lakh / crore, the way Indian traders read it. */
export function oiShort(contracts: number) {
  if (contracts >= 1e7) return `${(contracts / 1e7).toFixed(2)}Cr`
  if (contracts >= 1e5) return `${(contracts / 1e5).toFixed(2)}L`
  if (contracts >= 1e3) return `${(contracts / 1e3).toFixed(1)}K`
  return String(contracts)
}

export const toneClass = (n: number) => (n >= 0 ? "ui-text-green" : "ui-text-red")
