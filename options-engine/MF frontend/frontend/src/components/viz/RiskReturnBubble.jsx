import { useMemo } from 'react'
import {
  ScatterChart,
  Scatter,
  XAxis,
  YAxis,
  ZAxis,
  CartesianGrid,
  Tooltip,
  ResponsiveContainer,
  ReferenceLine,
  ReferenceArea,
  Cell,
} from 'recharts'
import { theme } from '../../lib/theme'
import { formatPct, formatNum, formatCrores, toNum } from '../../lib/format'
import { VizEmpty, TipShell, TipRow, axisTick, tierColor } from './_shared'

function BubbleTooltip({ active, payload }) {
  if (!active || !payload?.length) return null
  const p = payload[0].payload
  return (
    <TipShell title={p.ticker ? `${p.name} · ${p.ticker}` : p.name}>
      <TipRow label="Return" value={formatPct(p.ret)} color={p.ret >= 0 ? theme.positive.light : theme.negative.light} />
      <TipRow label="Volatility" value={`${formatNum(p.vol)}%`} />
      {p.hasAum ? <TipRow label="AUM" value={formatCrores(p.aum)} /> : null}
      <TipRow label="Tier" value={p.tier || '—'} color={p.color} />
    </TipShell>
  )
}

/**
 * Risk–return bubble: X = volatility, Y = return, bubble size = AUM,
 * colour = tier, with a quadrant overlay split at the medians.
 * Pure props in, no fetching.
 */
export default function RiskReturnBubble({
  funds,
  xThreshold,
  yThreshold,
  thresholdLabel = 'the compared-set median',
  height = 320,
  xLabel = 'Volatility',
  yLabel = 'Return',
}) {
  const { points, tiers, xDomain, yDomain, xMid, yMid } = useMemo(() => {
    const rows = (funds || [])
      .map((f, i) => {
        const vol = toNum(f.volatility)
        const ret = toNum(f.return)
        if (vol == null || ret == null) return null
        const aum = toNum(f.aum)
        return {
          id: f.id ?? f.ticker ?? f.name ?? `fund-${i}`,
          name: f.name || f.ticker || f.id || 'Fund',
          ticker: f.ticker,
          vol,
          ret,
          aum: aum ?? 0,
          hasAum: aum != null,
          tier: f.tier ?? 'Unrated',
          color: f.color,
        }
      })
      .filter(Boolean)

    if (rows.length === 0) {
      return { points: [], tiers: [], xDomain: [0, 1], yDomain: [0, 1], xMid: 0.5, yMid: 0.5 }
    }

    const tierList = [...new Set(rows.map((r) => r.tier))]
    const withColor = rows.map((r) => ({ ...r, color: r.color || tierColor(r.tier, tierList) }))
    const vols = withColor.map((r) => r.vol)
    const rets = withColor.map((r) => r.ret)
    const pad = (lo, hi) => {
      const span = hi - lo || Math.abs(hi) || 1
      return [lo - span * 0.1, hi + span * 0.1]
    }
    const xd = pad(Math.min(0, ...vols), Math.max(...vols))
    const yd = pad(Math.min(0, ...rets), Math.max(...rets))
    // The split is the MEDIAN of the compared set (never the midpoint of the
    // padded plotting range, which put every fund in one quadrant). Callers pass
    // the category median when they have it.
    const median = (arr) => {
      const s = [...arr].sort((a, b) => a - b)
      if (!s.length) return 0
      const m = s.length >> 1
      return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2
    }
    return {
      points: withColor,
      tiers: tierList,
      xDomain: xd,
      yDomain: yd,
      xMid: xThreshold ?? median(vols),
      yMid: yThreshold ?? median(rets),
    }
  }, [funds, xThreshold, yThreshold])

  if (points.length === 0) {
    return <VizEmpty title="No risk–return data" hint="Funds with both volatility and return are required to plot this view." height={height} />
  }

  const anyAum = points.some((p) => p.hasAum)
  const explicit = points.some((p) => p.color)

  // Only label quadrants that actually contain a fund — static corner labels on
  // an empty quadrant read as a broken chart.
  const quadrants = [
    { key: 'tl', x1: xDomain[0], x2: xMid, y1: yMid, y2: yDomain[1], fill: theme.positive.base, label: 'Lower risk · higher return', anchor: 'start', dx: 8 },
    { key: 'tr', x1: xMid, x2: xDomain[1], y1: yMid, y2: yDomain[1], fill: theme.accent.base, label: 'Higher risk · higher return', anchor: 'end', dx: -8 },
    { key: 'bl', x1: xDomain[0], x2: xMid, y1: yDomain[0], y2: yMid, fill: theme.warning.base, label: 'Lower risk · lower return', anchor: 'start', dx: 8 },
    { key: 'br', x1: xMid, x2: xDomain[1], y1: yDomain[0], y2: yMid, fill: theme.negative.base, label: 'Higher risk · lower return', anchor: 'end', dx: -8 },
  ]
  const occupied = {
    tl: points.some((p) => p.vol <= xMid && p.ret >= yMid),
    tr: points.some((p) => p.vol > xMid && p.ret >= yMid),
    bl: points.some((p) => p.vol <= xMid && p.ret < yMid),
    br: points.some((p) => p.vol > xMid && p.ret < yMid),
  }
  const aboveMedianReturn = points.filter((p) => p.ret >= yMid).length
  const belowMedianRisk = points.filter((p) => p.vol <= xMid).length

  return (
    <div className="w-full" role="img" aria-label="Risk–return scatter of funds: volatility versus return, bubble size by AUM, coloured by quality tier">
      <div style={{ height }}>
        <ResponsiveContainer width="100%" height="100%">
          <ScatterChart margin={{ top: 8, right: 16, bottom: 24, left: 4 }}>
            <CartesianGrid stroke="rgba(148,163,184,0.06)" />
            {quadrants.map((q, i) => (
              <ReferenceArea
                key={i}
                x1={q.x1}
                x2={q.x2}
                y1={q.y1}
                y2={q.y2}
                fill={q.fill}
                fillOpacity={occupied[q.key] ? 0.05 : 0.02}
                stroke="none"
                label={occupied[q.key] ? {
                  value: q.label,
                  position: 'insideTop',
                  offset: 10,
                  dx: q.dx,
                  fill: q.fill,
                  fontSize: 9,
                  opacity: 0.8,
                } : undefined}
              />
            ))}
            <XAxis
              type="number"
              dataKey="vol"
              name="Volatility"
              domain={xDomain}
              tick={axisTick}
              axisLine={false}
              tickLine={false}
              tickFormatter={(v) => `${formatNum(v, 0)}%`}
              label={{ value: xLabel, position: 'insideBottom', offset: -14, fill: theme.text.muted, fontSize: 10 }}
            />
            <YAxis
              type="number"
              dataKey="ret"
              name="Return"
              domain={yDomain}
              tick={axisTick}
              axisLine={false}
              tickLine={false}
              width={44}
              tickFormatter={(v) => `${formatNum(v, 0)}%`}
              label={{ value: yLabel, angle: -90, position: 'insideLeft', fill: theme.text.muted, fontSize: 10 }}
            />
            <ZAxis type="number" dataKey="aum" name="AUM" range={[50, 650]} />
            <ReferenceLine x={xMid} stroke={theme.border.whiteHigh} strokeDasharray="3 3" />
            <ReferenceLine y={yMid} stroke={theme.border.whiteHigh} strokeDasharray="3 3" />
            <Tooltip content={<BubbleTooltip />} cursor={{ strokeDasharray: '3 3', stroke: theme.border.whiteMid }} />
            <Scatter data={points} isAnimationActive={false}>
              {points.map((p) => (
                <Cell key={p.id} fill={p.color} fillOpacity={0.3} stroke={p.color} strokeWidth={1.2} />
              ))}
            </Scatter>
          </ScatterChart>
        </ResponsiveContainer>
      </div>

      <div className="mt-1 flex flex-wrap items-center gap-x-4 gap-y-1 px-1">
        {(explicit
          ? points.map((p) => ({ key: p.id, label: p.name, color: p.color }))
          : tiers.map((t) => ({ key: t, label: t, color: tierColor(t, tiers) }))
        ).map((item) => (
          <span key={item.key} className="flex items-center gap-1.5 text-[9px]" style={{ color: theme.text.muted }}>
            <span className="h-2 w-2 rounded-full" style={{ background: item.color }} /> {item.label}
          </span>
        ))}
        {anyAum && (
          <span className="flex items-center gap-2 text-[9px]" style={{ color: theme.text.muted }} aria-label="Bubble size key: AUM">
            size = AUM
            {[0.35, 0.65, 1].map((s) => (
              <span key={s} className="inline-block rounded-full" style={{ width: 4 + s * 10, height: 4 + s * 10, background: 'rgba(148,163,184,0.35)' }} />
            ))}
            <span>small → large</span>
          </span>
        )}
        {!anyAum && <span className="text-[9px]" style={{ color: theme.text.muted }}>AUM unavailable — fixed bubble size</span>}
      </div>

      <p className="mt-1.5 px-1 text-[0.65rem] text-[#8A9CB5]">
        Split at {thresholdLabel}. {aboveMedianReturn} of {points.length} fund{points.length === 1 ? '' : 's'} sit at or above the
        median return; {belowMedianRisk} at or below the median risk. Association, not causation — a past risk–return
        relationship need not persist.
      </p>
    </div>
  )
}
