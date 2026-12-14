import { useMemo } from 'react'
import { ComposedChart, Area, Line, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer } from 'recharts'
import { theme } from '../../lib/theme'
import { toNum } from '../../lib/format'
import { VizEmpty, TipShell, TipRow, axisTick, withAlpha } from './_shared'

/**
 * Monte-Carlo fan chart — a P10/P50/P90 band over time.
 *
 * Accepts parallel arrays `{ years, p10, p50, p90 }` (or separate props). Only
 * rows where all three percentiles are finite are plotted, so the band is never
 * implied from missing data. The P10 area is filled with the page background to
 * carve the band out of the P90 fill; the median is drawn as a line.
 */

function FanTooltip({ active, payload, label, valueFormatter }) {
  if (!active || !payload?.length) return null
  const d = payload[0].payload
  return (
    <TipShell title={String(label)}>
      <TipRow label="P90" value={valueFormatter(d.p90)} color={theme.accent.light} />
      <TipRow label="P50 (median)" value={valueFormatter(d.p50)} color={theme.accent.base} />
      <TipRow label="P10" value={valueFormatter(d.p10)} color={theme.text.secondary} />
    </TipShell>
  )
}

export default function FanChart({ years, p10, p50, p90, height = 260, valueFormatter, xLabel = 'Year' }) {
  const fmt = valueFormatter || ((v) => (v == null ? '—' : Number(v).toLocaleString('en-IN')))

  const rows = useMemo(() => {
    const ys = Array.isArray(years) ? years : []
    const a10 = Array.isArray(p10) ? p10 : []
    const a50 = Array.isArray(p50) ? p50 : []
    const a90 = Array.isArray(p90) ? p90 : []
    const n = Math.max(ys.length, a10.length, a50.length, a90.length)
    const out = []
    for (let i = 0; i < n; i += 1) {
      const lo = toNum(a10[i])
      const mid = toNum(a50[i])
      const hi = toNum(a90[i])
      if (lo == null || mid == null || hi == null) continue
      out.push({ year: ys[i] ?? i, p10: lo, p50: mid, p90: hi })
    }
    return out
  }, [years, p10, p50, p90])

  if (rows.length < 2) {
    return (
      <VizEmpty
        title="Fan unavailable"
        hint="A percentile series (P10/P50/P90) with at least two periods is required to draw the fan."
        height={height}
      />
    )
  }

  return (
    <div className="w-full" data-testid="fan-chart" role="img" aria-label="Monte-Carlo projection fan: P10 to P90 band with median (P50) line">
      <div style={{ height }}>
        <ResponsiveContainer width="100%" height="100%">
          <ComposedChart data={rows} margin={{ top: 10, right: 16, bottom: 4, left: 4 }}>
            <CartesianGrid strokeDasharray="3 3" stroke="rgba(148,163,184,0.08)" />
            <XAxis
              dataKey="year"
              tick={axisTick}
              axisLine={false}
              tickLine={false}
              label={{ value: xLabel, position: 'insideBottom', offset: -4, fill: theme.text.muted, fontSize: 10 }}
            />
            <YAxis tick={axisTick} axisLine={false} tickLine={false} width={58} tickFormatter={fmt} />
            <Tooltip content={<FanTooltip valueFormatter={fmt} />} />
            <Area
              type="monotone"
              dataKey="p90"
              name="P90"
              stroke={theme.accent.light}
              strokeWidth={1.2}
              strokeDasharray="4 3"
              fill={withAlpha(theme.accent.base, 0.15)}
              isAnimationActive={false}
            />
            <Area
              type="monotone"
              dataKey="p10"
              name="P10"
              stroke={theme.accent.light}
              strokeWidth={1.2}
              fill={theme.background.primary}
              isAnimationActive={false}
            />
            <Line
              type="monotone"
              dataKey="p50"
              name="P50"
              stroke={theme.accent.base}
              strokeWidth={2}
              dot={false}
              isAnimationActive={false}
            />
          </ComposedChart>
        </ResponsiveContainer>
      </div>
      <div className="mt-1 flex flex-wrap items-center gap-x-4 gap-y-1 px-1 text-[9px]" style={{ color: theme.text.muted }}>
        <span className="flex items-center gap-1.5">
          <span className="h-2 w-3 rounded-sm" style={{ background: withAlpha(theme.accent.base, 0.3) }} /> P10–P90 band
        </span>
        <span className="flex items-center gap-1.5">
          <span className="h-0.5 w-4 rounded" style={{ background: theme.accent.base }} /> median (P50)
        </span>
        <span>simulated percentile fan · not a guarantee</span>
      </div>
    </div>
  )
}
