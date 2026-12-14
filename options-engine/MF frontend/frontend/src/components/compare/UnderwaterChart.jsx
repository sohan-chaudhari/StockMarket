import {
  AreaChart, Area, XAxis, YAxis, CartesianGrid, Tooltip, ReferenceLine, ResponsiveContainer,
} from 'recharts'
import { useMemo } from 'react'
import { theme } from '../../lib/theme'
import { BENCHMARK_COLOR } from '../../lib/compareColors'
import { VizEmpty, TipShell, TipRow, axisTick } from '../viz'

/**
 * UnderwaterChart — every fund's drawdown on one shared time axis (% below its
 * running peak, 0 = a fresh high). Shows the *depth and length* of losses, which
 * a single max-drawdown number hides. Fund lines carry their own colour; the
 * benchmark is a thin grey context line.
 */

function UnderwaterTooltip({ active, payload, label }) {
  if (!active || !payload?.length) return null
  const rows = [...payload].sort((a, b) => (a.value ?? 0) - (b.value ?? 0))
  return (
    <TipShell title={label}>
      {rows.map((p) => (
        <TipRow
          key={p.dataKey}
          label={p.name}
          color={p.stroke}
          value={p.value == null ? '—' : `${Number(p.value).toFixed(2)}%`}
        />
      ))}
    </TipShell>
  )
}

export default function UnderwaterChart({ axis = [], series = {}, benchmark = null, benchmarkCode, funds = [], height = 300 }) {
  const rows = useMemo(() => axis.map((d, i) => {
    const row = { date: d }
    for (const f of funds) row[f.scheme_code] = series[f.scheme_code]?.[i] ?? null
    if (benchmark) row.__benchmark__ = benchmark[i] ?? null
    return row
  }), [axis, series, benchmark, funds])
  const hasData = rows.length > 1 && funds.some((f) => (series[f.scheme_code] || []).some((v) => v != null))
  if (!hasData) {
    return <VizEmpty title="No aligned drawdown data" hint="The underwater curve needs a shared NAV window across the selected funds." height={height} />
  }

  return (
    <div className="w-full" role="img" aria-label="Underwater drawdown curves for the compared funds on one shared axis">
      <div style={{ height }}>
        <ResponsiveContainer width="100%" height="100%">
          <AreaChart data={rows} margin={{ top: 8, right: 18, bottom: 22, left: 4 }}>
            <defs>
              {funds.map((f) => (
                <linearGradient key={f.scheme_code} id={`uw-${f.scheme_code}`} x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor={f.color} stopOpacity={0.28} />
                  <stop offset="100%" stopColor={f.color} stopOpacity={0.02} />
                </linearGradient>
              ))}
            </defs>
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
              width={48}
              tickFormatter={(v) => `${v}%`}
            />
            <ReferenceLine y={0} stroke="rgba(148,163,184,0.25)" />
            <Tooltip content={<UnderwaterTooltip />} />
            {benchmark && (
              <Area
                type="monotone"
                dataKey="__benchmark__"
                name={benchmarkCode || 'Benchmark'}
                stroke={BENCHMARK_COLOR}
                strokeWidth={1.2}
                strokeDasharray="4 3"
                fill="none"
                dot={false}
                isAnimationActive={false}
                connectNulls
              />
            )}
            {funds.map((f) => (
              <Area
                key={f.scheme_code}
                type="monotone"
                dataKey={f.scheme_code}
                name={f.scheme_name}
                stroke={f.color}
                strokeWidth={1.8}
                fill={`url(#uw-${f.scheme_code})`}
                dot={false}
                isAnimationActive={false}
                connectNulls={false}
              />
            ))}
          </AreaChart>
        </ResponsiveContainer>
      </div>
      <div className="mt-1 flex flex-wrap items-center gap-x-4 gap-y-1 px-1 text-[11px]" style={{ color: theme.text.muted }}>
        {funds.map((f) => (
          <span key={f.scheme_code} className="flex items-center gap-1.5">
            <span className="inline-block h-2 w-2 rounded-full" style={{ background: f.color }} />
            {f.amc_short_name || f.scheme_name}
          </span>
        ))}
        <span>0% = a fresh high · deeper = worse</span>
      </div>
    </div>
  )
}
