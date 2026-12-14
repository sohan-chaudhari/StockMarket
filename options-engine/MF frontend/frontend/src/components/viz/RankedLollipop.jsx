import { useMemo } from 'react'
import { BarChart, Bar, Cell, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer, ReferenceLine, LabelList } from 'recharts'
import { theme, semanticColor } from '../../lib/theme'
import { formatPct, formatSigned, toNum } from '../../lib/format'
import { VizEmpty, TipShell, TipRow, axisTick } from './_shared'

function LollipopTooltip({ active, payload, valueLabel, fmt }) {
  if (!active || !payload?.length) return null
  const d = payload[0].payload
  return (
    <TipShell title={d.label}>
      <TipRow label={valueLabel} value={fmt(d.value)} color={d.color} />
      {d.sub ? <TipRow label="Note" value={d.sub} /> : null}
    </TipShell>
  )
}

function EndDot({ x, y, width, height, index, rows, fmt }) {
  const row = rows[index]
  if (!row) return null
  const cy = y + height / 2
  const positive = row.value >= 0
  const dotX = positive ? x + width : x
  return (
    <g>
      <circle cx={dotX} cy={cy} r={3.2} fill={row.color} />
      <text
        x={positive ? dotX + 7 : dotX - 7}
        y={cy + 3}
        fontSize={10}
        fontFamily={theme.font.mono}
        fontWeight={600}
        fill={row.color}
        textAnchor={positive ? 'start' : 'end'}
      >
        {fmt(row.value)}
      </text>
    </g>
  )
}

/**
 * Horizontal ranked lollipop for peer ranks / top funds.
 * items: [{ id?, label, value, sub?, color? }]
 */
export default function RankedLollipop({
  items,
  valueLabel = 'Value',
  unit = '',
  height,
  maxItems = 20,
  colorBy = 'rank',
  sort = true,
  valueFormatter,
}) {
  const fmt = valueFormatter || ((v) => (unit === '%' ? formatPct(v, 1) : formatSigned(v, 2, unit)))

  const data = useMemo(() => {
    const clean = (items || [])
      .map((it) => {
        const value = toNum(it.value)
        if (value == null) return null
        return { id: it.id ?? it.key ?? it.label, label: it.label ?? it.id ?? '—', value, sub: it.sub, color: it.color }
      })
      .filter(Boolean)
    const ordered = sort ? [...clean].sort((a, b) => b.value - a.value) : clean
    return ordered.slice(0, maxItems).map((d, i) => ({
      ...d,
      color: d.color || (colorBy === 'value' ? semanticColor(d.value) : theme.chartPalette[i % theme.chartPalette.length]),
    }))
  }, [items, maxItems, colorBy, sort])

  if (data.length === 0) {
    return <VizEmpty title="Nothing to rank" hint="No ranked values were supplied for this view." height={height ?? 200} />
  }

  const chartHeight = height ?? Math.max(120, data.length * 30 + 24)

  return (
    <div className="w-full" role="img" aria-label={`Ranked ${valueLabel} lollipop chart`}>
      <div style={{ height: chartHeight }}>
        <ResponsiveContainer width="100%" height="100%">
          <BarChart data={data} layout="vertical" margin={{ top: 4, right: 52, bottom: 4, left: 4 }}>
            <CartesianGrid horizontal={false} stroke="rgba(148,163,184,0.06)" />
            <XAxis type="number" tick={axisTick} axisLine={false} tickLine={false} tickFormatter={(v) => (unit === '%' ? `${v}%` : v)} />
            <YAxis
              type="category"
              dataKey="label"
              width={112}
              tick={{ fontSize: 11, fill: theme.text.secondary }}
              axisLine={false}
              tickLine={false}
              tickFormatter={(v) => (String(v).length > 16 ? `${String(v).slice(0, 15)}…` : v)}
            />
            <ReferenceLine x={0} stroke={theme.border.whiteMid} />
            <Tooltip
              content={<LollipopTooltip valueLabel={valueLabel} fmt={fmt} />}
              cursor={{ fill: 'rgba(255,255,255,0.03)' }}
            />
            <Bar dataKey="value" barSize={3} isAnimationActive={false}>
              {data.map((d) => (
                <Cell key={d.id} fill={d.color} fillOpacity={0.65} />
              ))}
              <LabelList dataKey="value" content={(p) => <EndDot {...p} rows={data} fmt={fmt} />} />
            </Bar>
          </BarChart>
        </ResponsiveContainer>
      </div>
      <p className="mt-1 px-1 text-[9px]" style={{ color: theme.text.muted }}>
        Ranked by {valueLabel.toLowerCase()}{sort ? ' (descending)' : ''} · stick ends at the observed value
      </p>
    </div>
  )
}
