import {
  LineChart, Line, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer,
} from 'recharts'
import { useMemo } from 'react'
import { theme } from '../../lib/theme'
import { BENCHMARK_COLOR } from '../../lib/compareColors'
import { VizEmpty, TipShell, TipRow, axisTick } from '../viz'

/**
 * GrowthCompareChart — "Growth of ₹10,000" for 2–5 funds on one aligned axis,
 * rebased to 10,000 at each fund's first NAV, with the category benchmark as a
 * grey dashed context line. Colour identity comes from the pinned order, and
 * each series is directly named in the legend. No forward-fill before a fund's
 * first NAV (honest gaps).
 */

const WIDTH = { fontSize: 11 }

function GrowthTooltip({ active, payload, label }) {
  if (!active || !payload?.length) return null
  const rows = [...payload].sort((a, b) => (b.value ?? -Infinity) - (a.value ?? -Infinity))
  return (
    <TipShell title={label}>
      {rows.map((p) => (
        <TipRow
          key={p.dataKey}
          label={p.name}
          color={p.stroke}
          value={p.value == null ? '—' : `₹${Number(p.value).toLocaleString('en-IN', { maximumFractionDigits: 0 })}`}
        />
      ))}
    </TipShell>
  )
}

export default function GrowthCompareChart({ axis = [], series = {}, benchmark = null, benchmarkCode, funds = [], height = 320 }) {
  const rows = useMemo(() => axis.map((d, i) => {
    const row = { date: d }
    for (const f of funds) row[f.scheme_code] = series[f.scheme_code]?.[i] ?? null
    if (benchmark) row.__benchmark__ = benchmark[i] ?? null
    return row
    // Rebuilding this on every parent render (a pin toggle, a column toggle) is wasted work:
    // it is a pure function of the aligned series.
  }), [axis, series, benchmark, funds])
  const hasData = rows.length > 1 && funds.some((f) => (series[f.scheme_code] || []).some((v) => v != null))
  if (!hasData) {
    return <VizEmpty title="No aligned growth data" hint="Rebased growth needs a shared NAV window across the selected funds." height={height} />
  }

  return (
    <div className="w-full" role="img" aria-label="Growth of ten thousand rupees for the compared funds on one aligned axis">
      <div style={{ height }}>
        <ResponsiveContainer width="100%" height="100%">
          <LineChart data={rows} margin={{ top: 8, right: 18, bottom: 22, left: 4 }}>
            <CartesianGrid stroke="rgba(148,163,184,0.06)" />
            <XAxis
              dataKey="date"
              tick={axisTick}
              axisLine={false}
              tickLine={false}
              minTickGap={48}
              tickFormatter={(d) => String(d).slice(0, 7)}
            />
            <YAxis
              tick={axisTick}
              axisLine={false}
              tickLine={false}
              width={52}
              tickFormatter={(v) => `₹${Math.round(v / 1000)}k`}
            />
            <Tooltip content={<GrowthTooltip />} />
            {benchmark && (
              <Line
                type="monotone"
                dataKey="__benchmark__"
                name={benchmarkCode || 'Benchmark'}
                stroke={BENCHMARK_COLOR}
                strokeWidth={1.4}
                strokeDasharray="4 3"
                dot={false}
                isAnimationActive={false}
                connectNulls
              />
            )}
            {funds.map((f) => (
              <Line
                key={f.scheme_code}
                type="monotone"
                dataKey={f.scheme_code}
                name={f.scheme_name}
                stroke={f.color}
                strokeWidth={2}
                dot={false}
                isAnimationActive={false}
                connectNulls={false}
              />
            ))}
          </LineChart>
        </ResponsiveContainer>
      </div>
      <div className="mt-1 flex flex-wrap items-center gap-x-4 gap-y-1 px-1" style={WIDTH}>
        {funds.map((f) => (
          <span key={f.scheme_code} className="flex items-center gap-1.5" style={{ color: theme.text.muted }}>
            <span className="inline-block h-[3px] w-4 rounded" style={{ background: f.color }} />
            {f.amc_short_name || f.scheme_name}
          </span>
        ))}
        {benchmark && (
          <span className="flex items-center gap-1.5" style={{ color: theme.text.muted }}>
            <span className="inline-block h-[3px] w-4 rounded" style={{ background: BENCHMARK_COLOR }} />
            {benchmarkCode || 'Benchmark'}
          </span>
        )}
      </div>
    </div>
  )
}
