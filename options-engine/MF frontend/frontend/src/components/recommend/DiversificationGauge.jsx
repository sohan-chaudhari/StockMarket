import { theme } from '../../lib/theme'

/**
 * DiversificationGauge — the 0–100 complement of the measured PRS.
 *
 * The backend owns the score and the label (`diversification.score`); this is
 * only the visual. A missing score is rendered as "Not measured", never as 0.
 */
export default function DiversificationGauge({
  score,
  label,
  size = 220,
  ariaLabel,
}) {
  const has = typeof score === 'number' && Number.isFinite(score)
  const value = has ? Math.max(0, Math.min(100, score)) : 0
  const cx = size / 2
  const cy = size / 2
  const r = size * 0.40
  const stroke = Math.max(10, size * 0.055)
  const x1 = cx - r
  const x2 = cx + r
  const color = !has
    ? theme.text.muted
    : value >= 60 ? theme.positive.base
      : value >= 45 ? theme.warning.base
        : theme.negative.base
  const path = `M ${x1} ${cy} A ${r} ${r} 0 0 1 ${x2} ${cy}`
  const height = cy + 58

  return (
    <div
      className="relative flex flex-col items-center"
      role="img"
      aria-label={ariaLabel || (has
        ? `Diversification score ${value.toFixed(1)} out of 100${label ? `, ${label}` : ''}`
        : 'Diversification not measured')}
    >
      <svg width={size} height={height} viewBox={`0 0 ${size} ${height}`} aria-hidden="true">
        <path
          d={path}
          fill="none"
          stroke="rgba(148,163,184,0.16)"
          strokeWidth={stroke}
          strokeLinecap="round"
        />
        {has && value > 0 && (
          <path
            d={path}
            fill="none"
            stroke={color}
            strokeWidth={stroke}
            strokeLinecap="round"
            pathLength="100"
            strokeDasharray={`${value} 100`}
            style={{ transition: 'stroke-dasharray 600ms ease' }}
          />
        )}
        <text
          x={cx}
          y={cy - 10}
          textAnchor="middle"
          className="num"
          style={{ fill: theme.text.primary, fontSize: size * 0.20, fontWeight: 700 }}
        >
          {has ? value.toFixed(1) : '—'}
        </text>
        <text
          x={cx}
          y={cy + 12}
          textAnchor="middle"
          style={{ fill: theme.text.muted, fontSize: size * 0.055, letterSpacing: '0.08em' }}
        >
          OUT OF 100
        </text>
        <text
          x={11}
          y={cy + 18}
          textAnchor="start"
          style={{ fill: theme.text.muted, fontSize: size * 0.05 }}
        >
          0
        </text>
        <text
          x={size - 11}
          y={cy + 18}
          textAnchor="end"
          style={{ fill: theme.text.muted, fontSize: size * 0.05 }}
        >
          100
        </text>
        <text
          x={cx}
          y={cy + 40}
          textAnchor="middle"
          style={{ fill: color, fontSize: size * 0.07, fontWeight: 700 }}
        >
          {has ? (label || 'Measured') : 'Not measured'}
        </text>
      </svg>
    </div>
  )
}
