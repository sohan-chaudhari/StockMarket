import { theme } from '../../lib/theme'
import { clamp, toNum } from '../../lib/format'

const START_DEG = 135
const SWEEP_DEG = 270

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
 * Goal funding ring. `progressPct` is the stored 0–1 progress or null when the
 * target is unknown — a null renders an honest "NO TARGET" gauge, never a
 * fabricated percentage.
 */
export default function GoalRing({ progressPct, size = 128, stroke = 11, color }) {
  const value = toNum(progressPct)
  const has = value != null && Number.isFinite(value)
  const frac = has ? clamp(value, 0, 1) : 0
  const cx = size / 2
  const cy = size / 2
  const r = (size - stroke) / 2
  const end = START_DEG + SWEEP_DEG * frac
  const gradId = `goal-ring-${Math.round(size)}-${stroke}`

  return (
    <svg
      width={size}
      height={size}
      viewBox={`0 0 ${size} ${size}`}
      className="block shrink-0"
      role="img"
      aria-label={has ? `${Math.round(frac * 100)} percent of goal funded` : 'Goal progress unavailable'}
    >
      <defs>
        <linearGradient id={gradId} x1="0%" y1="0%" x2="100%" y2="100%">
          <stop offset="0%" stopColor={theme.accent.base} />
          <stop offset="100%" stopColor={theme.positive.base} />
        </linearGradient>
      </defs>
      <path
        d={arcPath(cx, cy, r, START_DEG, START_DEG + SWEEP_DEG)}
        fill="none"
        stroke={theme.border.whiteLow}
        strokeWidth={stroke}
        strokeLinecap="round"
      />
      {frac > 0 ? (
        <path
          d={arcPath(cx, cy, r, START_DEG, end)}
          fill="none"
          stroke={color || `url(#${gradId})`}
          strokeWidth={stroke}
          strokeLinecap="round"
        />
      ) : null}
      <text
        x={cx}
        y={cy - 2}
        textAnchor="middle"
        dominantBaseline="middle"
        fontSize={size * 0.2}
        fontWeight={700}
        fontFamily={theme.font.mono}
        fill={theme.text.primary}
      >
        {has ? `${Math.round(frac * 100)}%` : '—'}
      </text>
      <text
        x={cx}
        y={cy + size * 0.15}
        textAnchor="middle"
        fontSize={9}
        fontWeight={600}
        letterSpacing={1}
        fill={theme.text.muted}
      >
        {has ? 'FUNDED' : 'NO TARGET'}
      </text>
    </svg>
  )
}
