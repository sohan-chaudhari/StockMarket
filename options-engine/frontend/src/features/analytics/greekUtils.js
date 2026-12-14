// Shared helpers for the four dealer-Greek exposure pages (GEX / DEX / VEX /
// Charm). Before this, each section file carried its own byte-identical copy
// of fmtCr, a near-identical groupByStrike (differing only in the profile's
// value field name), the same call/put wall reduction, and the same 4-column
// call/put/net StrikeDataTable config. Consolidating them here removes ~60
// lines of duplication across those four files and guarantees the four pages
// format Crores, group strikes, and render their strike tables identically —
// "one team built it" at the code level, not just visually.

// Format a raw rupee figure as Crores (backend Greek aggregates are in raw ₹).
//
// TB-04: the implementation moved to `utils/format.js` (one formatter for the whole
// app). Re-exported here so the four Greek sections that import `fmtCr` from this
// module keep working, and so there is exactly one Crore convention in the codebase.
export { fmtCr } from '../../utils/format'

// `greekTableColumns` below calls fmtCr directly, so the local binding is needed
// as well as the re-export above.
import { fmtCr } from '../../utils/format'

// Collapse a flat per-contract profile ([{strike, option_type, [valueKey]}])
// into one row per strike with summed call/put values, sorted by strike.
// GEX doesn't use this (its backend ships pre-grouped call_gex/put_gex rows);
// DEX/VEX/Charm all do, differing only in valueKey ('dex' / 'vex' / 'charm').
export function groupByStrike(profile, valueKey) {
  const m = new Map()
  for (const p of profile || []) {
    const row = m.get(p.strike) || { strike: p.strike, call: 0, put: 0 }
    const v = Number(p[valueKey]) || 0
    if (p.option_type === 'CE') row.call += v
    else if (p.option_type === 'PE') row.put += v
    m.set(p.strike, row)
  }
  return [...m.values()].sort((a, b) => a.strike - b.strike)
}

// Flatten a profile into [{strike, value}] with net (signed) value per strike —
// the shape StrikeHeatmap consumes for its sign+magnitude intensity strip.
export function netByStrike(profile, key) {
  const m = new Map()
  for (const p of profile || []) {
    m.set(p.strike, (m.get(p.strike) || 0) + (Number(p[key]) || 0))
  }
  return [...m.entries()].map(([strike, value]) => ({ strike, value }))
}

// The peak call/put concentration strikes from grouped rows. useAbs picks the
// largest-magnitude strike (Charm, whose values swing sign across strikes)
// rather than the largest signed value (GEX/DEX/VEX, where the peak wall is the
// most positive strike).
export function computeWalls(rows, useAbs = false) {
  if (!rows || rows.length === 0) return { callWall: null, putWall: null }
  const better = useAbs
    ? (a, b, k) => (Math.abs(b[k]) > Math.abs(a[k]) ? b : a)
    : (a, b, k) => (b[k] > a[k] ? b : a)
  return {
    callWall: rows.reduce((a, b) => better(a, b, 'call')).strike,
    putWall: rows.reduce((a, b) => better(a, b, 'put')).strike,
  }
}

// The standard Strike / Call / Put / Net 4-column config every Greek page's
// StrikeDataTable uses — label is the metric name ('GEX', 'DEX', 'VEX',
// 'Charm'). Call/put keep instrument-identity colors; net uses signal-direction
// colors, matching the Phase A color-axis separation.
export function greekTableColumns(label) {
  return [
    { key: 'strike', label: 'Strike', align: 'left', color: () => '#E2E8F0' },
    { key: 'call', label: `Call ${label}`, fmt: fmtCr, color: () => 'var(--instrument-call)' },
    { key: 'put', label: `Put ${label}`, fmt: fmtCr, color: () => 'var(--instrument-put)' },
    { key: 'net', label: `Net ${label}`, fmt: fmtCr, color: (v) => (v >= 0 ? 'var(--signal-bullish)' : 'var(--signal-bearish)') },
  ]
}
