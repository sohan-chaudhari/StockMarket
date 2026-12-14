import { useMemo } from 'react'
import {
  ScatterChart, Scatter, XAxis, YAxis, ZAxis, CartesianGrid, Tooltip,
  ResponsiveContainer, ReferenceLine,
} from 'recharts'
import { theme } from '../../lib/theme'
import { VizEmpty, TipShell, TipRow, axisTick } from '../viz'
import { CONTEXT_COLOR } from '../../lib/compareColors'

/**
 * RiskReturnMap — "where do these funds sit in their category?"
 *
 * A grey **peer cloud** (the modal category cohort) forms the background, and the
 * compared funds are large labelled bubbles on top (size = AUM). The crosshair is
 * the **category median** (never the padded-domain midpoint, and never a
 * compared-set median). This replaces a bare scatter: the cloud gives the
 * context a scatter of 2–5 dots cannot, and every point is labelled.
 *
 * When the compared funds span several categories, funds outside the cloud's
 * cohort are drawn with a dashed ring and the caption says so — we never imply a
 * single peer set applies to all of them.
 */

function short(name, n = 16) {
  if (!name) return ''
  return name.length > n ? `${name.slice(0, n - 1)}…` : name
}

function FundDot(props) {
  const { cx, cy, payload, r } = props
  if (cx == null || cy == null) return null
  const radius = r || 9
  return (
    <g>
      <circle
        cx={cx}
        cy={cy}
        r={radius}
        fill={payload.color}
        fillOpacity={payload.offCohort ? 0.18 : 0.4}
        stroke={payload.color}
        strokeWidth={1.6}
        strokeDasharray={payload.offCohort ? '3 3' : undefined}
      />
      <text x={cx} y={cy - radius - 5} textAnchor="middle" fontSize={9.5} fill={payload.color} fontWeight={600}>
        {payload.short}
      </text>
    </g>
  )
}

function CloudDot(props) {
  const { cx, cy } = props
  if (cx == null || cy == null) return null
  return <circle cx={cx} cy={cy} r={2.6} fill={CONTEXT_COLOR} fillOpacity={0.28} />
}

function MapTooltip({ active, payload }) {
  if (!active || !payload?.length) return null
  const p = payload[0].payload
  if (p.isCloud) {
    return (
      <TipShell title="Category peer">
        <TipRow label="3Y CAGR" value={`${p.ret.toFixed(1)}%`} />
        <TipRow label="3Y volatility" value={`${p.vol.toFixed(1)}%`} />
      </TipShell>
    )
  }
  return (
    <TipShell title={p.full || p.short}>
      <TipRow label="3Y CAGR" value={`${p.ret.toFixed(1)}%`} color={p.color} />
      <TipRow label="3Y volatility" value={`${p.vol.toFixed(1)}%`} />
      {p.hasAum ? <TipRow label="AUM" value={`₹${Math.round(p.aum).toLocaleString('en-IN')} cr`} /> : null}
      {p.tier ? <TipRow label="Tier" value={p.tier} /> : null}
      {p.offCohort ? <TipRow label="Cohort" value="different category" /> : null}
    </TipShell>
  )
}

export default function RiskReturnMap({
  funds = [],
  cloud = [],
  xThreshold,
  yThreshold,
  cohortLabel,
  nPeers,
  mixed = false,
  height = 340,
}) {
  const { points, cloudPoints, xDomain, yDomain, xMid, yMid, anyAum } = useMemo(() => {
    const rows = (funds || [])
      .map((f, i) => {
        const vol = Number(f.volatility)
        const ret = Number(f.return)
        if (!Number.isFinite(vol) || !Number.isFinite(ret)) return null
        const aum = Number(f.aum)
        return {
          id: f.id ?? f.ticker ?? f.name ?? `f${i}`,
          full: f.name,
          short: short(f.name),
          vol,
          ret,
          aum: Number.isFinite(aum) ? aum : 0,
          hasAum: Number.isFinite(aum),
          tier: f.tier,
          color: f.color || theme.accent.light,
          offCohort: Boolean(f.offCohort),
        }
      })
      .filter(Boolean)

    const cl = (cloud || [])
      .map((c) => ({ vol: Number(c.vol), ret: Number(c.ret), isCloud: true }))
      .filter((c) => Number.isFinite(c.vol) && Number.isFinite(c.ret))

    if (!rows.length && !cl.length) {
      return { points: [], cloudPoints: [], xDomain: [0, 1], yDomain: [0, 1], xMid: 0.5, yMid: 0.5, anyAum: false }
    }

    const vols = [...rows.map((r) => r.vol), ...cl.map((c) => c.vol)]
    const rets = [...rows.map((r) => r.ret), ...cl.map((c) => c.ret)]
    const pad = (lo, hi) => {
      const span = hi - lo || Math.abs(hi) || 1
      return [lo - span * 0.08, hi + span * 0.08]
    }
    const xd = pad(Math.min(0, ...vols), Math.max(...vols))
    const yd = pad(Math.min(0, ...rets), Math.max(...rets))
    const median = (arr) => {
      const s = [...arr].sort((a, b) => a - b)
      if (!s.length) return 0
      const m = s.length >> 1
      return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2
    }
    const medians = {
      x: xThreshold != null ? Number(xThreshold) : median(cl.length ? cl.map((c) => c.vol) : rows.map((r) => r.vol)),
      y: yThreshold != null ? Number(yThreshold) : median(cl.length ? cl.map((c) => c.ret) : rows.map((r) => r.ret)),
    }
    return {
      points: rows,
      cloudPoints: cl,
      xDomain: xd,
      yDomain: yd,
      xMid: medians.x,
      yMid: medians.y,
      anyAum: rows.some((r) => r.hasAum),
    }
  }, [funds, cloud, xThreshold, yThreshold])

  if (!points.length) {
    return <VizEmpty title="No risk–return data" hint="Funds with both volatility and return are required to plot this view." height={height} />
  }

  const above = points.filter((p) => p.ret >= yMid).length
  const belowRisk = points.filter((p) => p.vol <= xMid).length

  return (
    <div className="w-full" role="img" aria-label="Risk–return map: the compared funds against their category peer cloud, with a category-median crosshair">
      <div style={{ height }}>
        <ResponsiveContainer width="100%" height="100%">
          <ScatterChart margin={{ top: 12, right: 24, bottom: 26, left: 6 }}>
            <CartesianGrid stroke="rgba(148,163,184,0.06)" />
            <XAxis
              type="number"
              dataKey="vol"
              domain={xDomain}
              tick={axisTick}
              axisLine={false}
              tickLine={false}
              tickFormatter={(v) => `${Math.round(v)}%`}
              label={{ value: '3Y Volatility →  (risk)', position: 'insideBottom', offset: -16, fill: theme.text.muted, fontSize: 10 }}
            />
            <YAxis
              type="number"
              dataKey="ret"
              domain={yDomain}
              tick={axisTick}
              axisLine={false}
              tickLine={false}
              width={46}
              tickFormatter={(v) => `${Math.round(v)}%`}
              label={{ value: '3Y CAGR →  (return)', angle: -90, position: 'insideLeft', fill: theme.text.muted, fontSize: 10 }}
            />
            <ZAxis type="number" dataKey="aum" range={[120, 900]} />
            <ReferenceLine x={xMid} stroke="rgba(148,163,184,0.35)" strokeDasharray="4 4" />
            <ReferenceLine y={yMid} stroke="rgba(148,163,184,0.35)" strokeDasharray="4 4" />
            <Tooltip content={<MapTooltip />} cursor={{ strokeDasharray: '3 3', stroke: theme.border.whiteMid }} />
            <Scatter data={cloudPoints} shape={<CloudDot />} isAnimationActive={false} legendType="none" />
            <Scatter data={points} shape={<FundDot />} isAnimationActive={false} legendType="none" />
          </ScatterChart>
        </ResponsiveContainer>
      </div>

      <div className="mt-1 flex flex-wrap items-center gap-x-4 gap-y-1 px-1 text-[9px]" style={{ color: theme.text.muted }}>
        <span className="flex items-center gap-1.5">
          <span className="inline-block h-2 w-2 rounded-full" style={{ background: CONTEXT_COLOR, opacity: 0.5 }} />
          {cohortLabel || 'Category'} peers{nPeers ? ` (${nPeers})` : ''}
        </span>
        {points.map((p) => (
          <span key={p.id} className="flex items-center gap-1.5">
            <span className="inline-block h-2.5 w-2.5 rounded-full" style={{ background: p.color }} />
            {p.full}
          </span>
        ))}
        {anyAum && <span>bubble size = AUM</span>}
      </div>

      <p className="mt-1.5 px-1 text-[0.65rem] text-[#8A9CB5]">
        Crosshair = category median (volatility {xMid.toFixed(1)}%, return {yMid.toFixed(1)}%).
        {mixed
          ? ' Funds span more than one category — dashed rings mark funds outside the peer cloud\u2019s category, so compare those with their own cohort.'
          : ` ${above} of ${points.length} fund${points.length === 1 ? '' : 's'} sit at or above the median return; ${belowRisk} at or below the median risk.`}
        {' '}Association, not causation — a past risk–return relationship need not persist.
      </p>
    </div>
  )
}
