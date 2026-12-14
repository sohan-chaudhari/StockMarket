import { useMemo } from 'react'
import { BarChart, Bar, Cell, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer, ReferenceLine } from 'recharts'
import { theme, semanticColor } from '../../lib/theme'
import { formatPct, toNum } from '../../lib/format'
import { VizEmpty, TipShell, TipRow, axisTick } from './_shared'

function WaterfallTooltip({ active, payload, fmt }) {
  if (!active || !payload?.length) return null
  const d = payload[0].payload
  const color = d.isTotal ? theme.accent.light : semanticColor(d.raw)
  return (
    <TipShell title={d.label}>
      <TipRow label={d.isTotal ? 'Total' : 'Contribution'} value={fmt(d.raw)} color={color} />
      {!d.isTotal ? <TipRow label="Cumulative" value={fmt(d.end)} /> : null}
    </TipShell>
  )
}

/**
 * Waterfall of contributions (allocation / selection / cost drag).
 * Each signed value stacks from the running total; an optional `kind: 'total'`
 * row (or an auto-appended total) closes the run. Props in, no fetching.
 *
 * items: [{ label, value, kind?: 'contribution'|'total'|'cost' }]
 */
export default function ReturnWaterfall({
  items,
  unit = '%',
  height,
  showTotal = true,
  totalLabel = 'Total',
  valueFormatter,
}) {
  const fmt = valueFormatter || ((v) => (unit === '%' ? formatPct(v) : `${v.toFixed(2)}${unit}`))

  const rows = useMemo(() => {
    const out = []
    let running = 0
    let sawTotal = false
    for (const it of items || []) {
      let v = toNum(it.value)
      if (v == null) continue
      if (it.kind === 'cost' || it.kind === 'drag') v = -Math.abs(v)
      if (it.kind === 'total') {
        sawTotal = true
        out.push({ key: it.id ?? `total-${out.length}`, label: it.label || totalLabel, base: Math.min(0, v), span: Math.abs(v), raw: v, end: v, isTotal: true })
        running = v
        continue
      }
      const start = running
      running += v
      out.push({ key: it.id ?? `row-${out.length}`, label: it.label || '—', base: Math.min(start, running), span: Math.abs(v), raw: v, end: running, isTotal: false })
    }
    if (showTotal && !sawTotal && out.length > 0) {
      out.push({ key: '__total', label: totalLabel, base: Math.min(0, running), span: Math.abs(running), raw: running, end: running, isTotal: true })
    }
    return out
  }, [items, showTotal, totalLabel])

  if (rows.length === 0) {
    return <VizEmpty title="No contributions to decompose" hint="Return / cost components are not present in this data." height={height ?? 200} />
  }

  const chartHeight = height ?? Math.max(140, rows.length * 34 + 40)

  return (
    <div className="w-full" role="img" aria-label="Waterfall of return contributions, allocation and selection effects, and cost drag">
      <div style={{ height: chartHeight }}>
        <ResponsiveContainer width="100%" height="100%">
          <BarChart data={rows} margin={{ top: 8, right: 12, bottom: 8, left: 4 }}>
            <CartesianGrid vertical={false} stroke="rgba(148,163,184,0.06)" />
            <XAxis
              dataKey="label"
              tick={{ fontSize: 10, fill: theme.text.secondary }}
              axisLine={false}
              tickLine={false}
              tickFormatter={(v) => (String(v).length > 12 ? `${String(v).slice(0, 11)}…` : v)}
            />
            <YAxis tick={axisTick} axisLine={false} tickLine={false} width={46} tickFormatter={(v) => `${v}${unit}`} />
            <ReferenceLine y={0} stroke={theme.border.whiteMid} />
            <Tooltip content={<WaterfallTooltip fmt={fmt} />} cursor={{ fill: 'rgba(255,255,255,0.03)' }} />
            <Bar dataKey="base" stackId="w" fill="transparent" isAnimationActive={false} />
            <Bar dataKey="span" stackId="w" barSize={26} isAnimationActive={false} radius={[3, 3, 3, 3]}>
              {rows.map((r) => (
                <Cell key={r.key} fill={r.isTotal ? theme.accent.base : semanticColor(r.raw)} fillOpacity={r.isTotal ? 0.9 : 0.55} />
              ))}
            </Bar>
          </BarChart>
        </ResponsiveContainer>
      </div>
      <div className="mt-1 flex flex-wrap items-center gap-x-4 gap-y-1 px-1">
        <span className="flex items-center gap-1.5 text-[9px]" style={{ color: theme.text.muted }}>
          <span className="h-2 w-2 rounded-sm" style={{ background: theme.positive.base }} /> Positive contribution
        </span>
        <span className="flex items-center gap-1.5 text-[9px]" style={{ color: theme.text.muted }}>
          <span className="h-2 w-2 rounded-sm" style={{ background: theme.negative.base }} /> Cost / drag
        </span>
        <span className="flex items-center gap-1.5 text-[9px]" style={{ color: theme.text.muted }}>
          <span className="h-2 w-2 rounded-sm" style={{ background: theme.accent.base }} /> Total
        </span>
      </div>
    </div>
  )
}
