import { useId, useMemo } from 'react'
import { AreaChart, Area, XAxis, YAxis } from 'recharts'
import { theme, semanticColor } from '../../lib/theme'
import { toNum } from '../../lib/format'

/**
 * Tiny inline trend line. Accepts either `values: number[]` or
 * `data: [{ value }]`. Renders an honest placeholder when there is
 * nothing meaningful (< 2 finite points) to draw.
 */
export default function Sparkline({
  values,
  data,
  width = 96,
  height = 28,
  color,
  strokeWidth = 1.5,
  fill = true,
}) {
  const gradId = `spark${useId().replace(/:/g, '')}`

  const points = useMemo(() => {
    const src = values || data || []
    return src
      .map((d, i) => ({ i, v: toNum(typeof d === 'object' && d !== null ? d.value ?? d.y : d) }))
      .filter((d) => d.v != null)
  }, [values, data])

  if (points.length < 2) {
    return (
      <div className="flex items-center justify-center text-[10px]" style={{ width, height, color: theme.text.muted }}>
        —
      </div>
    )
  }

  const delta = points[points.length - 1].v - points[0].v
  const lineColor = color || semanticColor(delta)

  return (
    <div style={{ width, height, lineHeight: 0 }} role="img" aria-label={`Trend sparkline (${points.length} points)`}>
      <AreaChart width={width} height={height} data={points} margin={{ top: 2, right: 2, bottom: 2, left: 2 }}>
        {fill ? (
          <defs>
            <linearGradient id={gradId} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor={lineColor} stopOpacity={0.35} />
              <stop offset="100%" stopColor={lineColor} stopOpacity={0} />
            </linearGradient>
          </defs>
        ) : null}
        <XAxis dataKey="i" hide />
        <YAxis dataKey="v" hide domain={['dataMin', 'dataMax']} />
        <Area
          type="monotone"
          dataKey="v"
          stroke={lineColor}
          strokeWidth={strokeWidth}
          fill={fill ? `url(#${gradId})` : 'transparent'}
          dot={false}
          isAnimationActive={false}
        />
      </AreaChart>
    </div>
  )
}
