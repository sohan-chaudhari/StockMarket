import { useMemo } from 'react'
import { theme } from '../../lib/theme'
import { toNum } from '../../lib/format'
import { withAlpha } from './_shared'

/**
 * Forced-distribution bell curve with a "you are here" marker.
 *
 * The quality engine ranks funds on a 0–100 tier score and then forces a
 * pre-registered share into each band (Top / Good / Average / Weak). This draws
 * that distribution as a normal curve over the score axis, shades each band,
 * and — when a percentile/score is supplied — pins the fund's position so the
 * tier split is transparent rather than a black box.
 *
 * Pure props, null-safe: with no marker it still renders the bands; with no
 * marker and no data it degrades to an honest placeholder.
 */

const DEFAULT_BANDS = [
  { key: 'Weak', label: 'Weak', from: 0, to: 10, color: theme.negative.base },
  { key: 'Average', label: 'Average', from: 10, to: 32.5, color: theme.warning.base },
  { key: 'Good', label: 'Good', from: 32.5, to: 67.5, color: theme.accent.base },
  { key: 'Top', label: 'Top', from: 67.5, to: 100, color: theme.positive.base },
]

const W = 600
const H = 190
const PLOT = { x0: 30, x1: 585, yTop: 18, yBase: 150 }
const MU = 50
const SIGMA = 17

function pdf(x) {
  return Math.exp(-0.5 * ((x - MU) / SIGMA) ** 2)
}

function sx(score) {
  return PLOT.x0 + (score / 100) * (PLOT.x1 - PLOT.x0)
}

function sy(value) {
  return PLOT.yBase - value * (PLOT.yBase - PLOT.yTop)
}

function bandFor(score, bands) {
  for (const b of bands) {
    if (score >= b.from && (score < b.to || (b.to === 100 && score <= 100))) return b
  }
  return null
}

export default function DistributionBellCurve({
  percentile = null,
  score = null,
  value = null,
  bands = DEFAULT_BANDS,
  height,
}) {
  const markerValue = toNum(percentile ?? score ?? value)
  const activeBands = Array.isArray(bands) && bands.length ? bands : DEFAULT_BANDS

  const curve = useMemo(() => {
    const pts = []
    for (let s = 0; s <= 100; s += 1) pts.push(`${sx(s).toFixed(1)},${sy(pdf(s)).toFixed(1)}`)
    return `M ${pts.join(' L ')}`
  }, [])

  const areaFor = useMemo(
    () =>
      activeBands.map((b) => {
        const from = Math.max(0, Math.min(100, b.from))
        const to = Math.max(0, Math.min(100, b.to))
        const pts = []
        for (let s = from; s <= to; s += 1) pts.push(`${sx(s).toFixed(1)},${sy(pdf(s)).toFixed(1)}`)
        const path = `M ${sx(from).toFixed(1)},${PLOT.yBase} L ${pts.join(' L ')} L ${sx(to).toFixed(1)},${PLOT.yBase} Z`
        return { ...b, path }
      }),
    [activeBands],
  )

  const marker = markerValue == null ? null : bandFor(markerValue, activeBands)
  const markerColor = marker?.color ?? theme.accent.base
  const markerX = markerValue == null ? null : sx(Math.max(0, Math.min(100, markerValue)))
  const markerY = markerValue == null ? null : sy(pdf(Math.max(0, Math.min(100, markerValue))))

  return (
    <div className="w-full">
      <svg viewBox={`0 0 ${W} ${H}`} className="block w-full" style={{ height: height ?? 'auto' }} role="img" aria-label="Forced tier distribution with your fund's position">
        {areaFor.map((b) => (
          <path key={b.key} d={b.path} fill={withAlpha(b.color, 0.18)} stroke={withAlpha(b.color, 0.5)} strokeWidth={1} />
        ))}
        <path d={curve} fill="none" stroke={theme.text.secondary} strokeWidth={1.5} />

        {activeBands.slice(1).map((b) => (
          <line
            key={`edge-${b.key}`}
            x1={sx(b.from)}
            x2={sx(b.from)}
            y1={PLOT.yTop}
            y2={PLOT.yBase}
            stroke={theme.border.whiteMid}
            strokeDasharray="3 3"
          />
        ))}
        <line x1={PLOT.x0} x2={PLOT.x1} y1={PLOT.yBase} y2={PLOT.yBase} stroke={theme.border.whiteLow} />

        {markerX != null && (
          <g>
            <line x1={markerX} x2={markerX} y1={PLOT.yTop} y2={PLOT.yBase} stroke={markerColor} strokeWidth={2} />
            <circle cx={markerX} cy={markerY} r={4} fill={markerColor} stroke={theme.background.primary} strokeWidth={1.5} />
            <text
              x={Math.min(Math.max(markerX, PLOT.x0 + 34), PLOT.x1 - 34)}
              y={PLOT.yTop - 4}
              textAnchor="middle"
              fontSize={9}
              fontFamily={theme.font.mono}
              fontWeight={700}
              fill={markerColor}
            >
              YOU ARE HERE
            </text>
          </g>
        )}

        {activeBands.map((b) => {
          const mid = (Math.max(0, b.from) + Math.min(100, b.to)) / 2
          return (
            <text
              key={`lbl-${b.key}`}
              x={sx(mid)}
              y={PLOT.yBase + 14}
              textAnchor="middle"
              fontSize={9}
              fontFamily={theme.font.mono}
              fill={b.color}
            >
              {b.label}
            </text>
          )
        })}
        <text x={PLOT.x0} y={PLOT.yBase + 28} textAnchor="start" fontSize={9} fill={theme.text.muted}>0</text>
        <text x={PLOT.x1} y={PLOT.yBase + 28} textAnchor="end" fontSize={9} fill={theme.text.muted}>100</text>
      </svg>

      <div className="mt-1 flex flex-wrap items-center gap-x-4 gap-y-1 px-1">
        {activeBands.map((b) => (
          <span key={b.key} className="flex items-center gap-1.5 text-[9px]" style={{ color: theme.text.muted }}>
            <span className="h-2 w-3 rounded-sm" style={{ background: withAlpha(b.color, 0.5) }} /> {b.label} · {b.from}–{b.to}
          </span>
        ))}
        <span className="text-[9px]" style={{ color: theme.text.muted }}>
          {markerValue == null
            ? 'band edges on the 0–100 tier score · forced share per tier'
            : `your score ${markerValue.toFixed(1)} → ${marker?.label ?? 'unbanded'}`}
        </span>
      </div>
    </div>
  )
}
