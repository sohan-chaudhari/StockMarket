import { theme } from '../../lib/theme'
import { clamp, toNum } from '../../lib/format'
import { VizEmpty } from './_shared'

const START = 225
const SWEEP = 270

function polar(cx, cy, r, deg) {
  const a = ((deg - 90) * Math.PI) / 180
  return { x: cx + r * Math.cos(a), y: cy + r * Math.sin(a) }
}

function arcPath(cx, cy, r, start, end) {
  const s = polar(cx, cy, r, start)
  const e = polar(cx, cy, r, end)
  const large = end - start > 180 ? 1 : 0
  return `M ${s.x} ${s.y} A ${r} ${r} 0 ${large} 1 ${e.x} ${e.y}`
}

/**
 * SVG radial gauge (0–100) for health / quality scores.
 * value: number|null. Colour auto-grades unless `color` is supplied.
 */
export default function HealthRing({
  value,
  label = 'Health',
  sublabel,
  size = 160,
  strokeWidth = 12,
  color,
}) {
  const v = toNum(value)

  if (v == null) {
    return <VizEmpty title="Score unavailable" hint={`${label} could not be computed for this entity.`} height={size} />
  }

  const pct = clamp(v / 100, 0, 1)
  const cx = size / 2
  const cy = size / 2
  const r = (size - strokeWidth) / 2
  const ringColor = color || (v >= 75 ? theme.positive.base : v >= 50 ? theme.warning.base : theme.negative.base)
  const end = START + SWEEP * pct

  return (
    <div className="flex flex-col items-center">
      <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} className="block" role="img" aria-label={`${label}: ${Math.round(v)} out of 100`}>
        <path d={arcPath(cx, cy, r, START, START + SWEEP)} fill="none" stroke={theme.border.whiteLow} strokeWidth={strokeWidth} strokeLinecap="round" />
        {pct > 0 ? (
          <path d={arcPath(cx, cy, r, START, end)} fill="none" stroke={ringColor} strokeWidth={strokeWidth} strokeLinecap="round" />
        ) : null}
        <text x={cx} y={cy + 2} textAnchor="middle" dominantBaseline="middle" fontSize={size * 0.24} fontWeight={700} fontFamily={theme.font.mono} fill={ringColor}>
          {Math.round(v)}
        </text>
        <text x={cx} y={cy + size * 0.22} textAnchor="middle" fontSize={9} fontWeight={600} letterSpacing={1} fill={theme.text.muted}>
          {(sublabel || 'out of 100').toUpperCase()}
        </text>
      </svg>
      <p className="mt-1 text-[11px] font-medium" style={{ color: theme.text.secondary }}>{label}</p>
    </div>
  )
}
