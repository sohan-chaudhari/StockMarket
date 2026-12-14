/**
 * donut — geometry helpers for the allocation donut chart.
 *
 * Kept out of the component file so the component module only exports components
 * (React fast-refresh), and so the arc maths can be unit-tested directly.
 */
import { SLEEVE_ORDER, sleeveColor, sleeveLabel } from './recommendColors'

const TAU = Math.PI * 2

function polar(cx, cy, r, angle) {
  return [cx + r * Math.cos(angle), cy + r * Math.sin(angle)]
}

/** Annular-sector path between two angles (radians, 0 = 3 o'clock). */
export function donutSlicePath(cx, cy, rOuter, rInner, start, end) {
  const large = end - start > Math.PI ? 1 : 0
  const [x1, y1] = polar(cx, cy, rOuter, start)
  const [x2, y2] = polar(cx, cy, rOuter, end)
  const [x3, y3] = polar(cx, cy, rInner, end)
  const [x4, y4] = polar(cx, cy, rInner, start)
  return [
    `M ${x1.toFixed(2)} ${y1.toFixed(2)}`,
    `A ${rOuter} ${rOuter} 0 ${large} 1 ${x2.toFixed(2)} ${y2.toFixed(2)}`,
    `L ${x3.toFixed(2)} ${y3.toFixed(2)}`,
    `A ${rInner} ${rInner} 0 ${large} 0 ${x4.toFixed(2)} ${y4.toFixed(2)}`,
    'Z',
  ].join(' ')
}

/** Build slices from a {sleeve: weight} map, in the shared sleeve order. */
export function toSlices(sleeves) {
  const entries = SLEEVE_ORDER
    .map((key) => ({ key, label: sleeveLabel(key), value: Number(sleeves?.[key] || 0), color: sleeveColor(key) }))
    .filter((s) => s.value > 0.0005)
  const total = entries.reduce((a, s) => a + s.value, 0) || 1
  return entries.map((s) => ({ ...s, pct: (s.value / total) * 100 }))
}

/** Cumulative start/end angles (with a gap) for each slice. */
export function sliceArcs(slices, gap = 0.012) {
  let angle = -Math.PI / 2
  return slices.map((s) => {
    const sweep = (s.pct / 100) * TAU
    const start = angle + gap / 2
    const end = angle + sweep - gap / 2
    angle += sweep
    return { ...s, start, end: Math.max(start + 0.001, end) }
  })
}
