import { useEffect, useMemo, useState } from 'react'
import client from '../../api/client'
import { Panel, SkeletonLoader, Button } from '../ui'

/**
 * TierDistributionPanel — a BEESWARM distribution (your Image 1): one row per
 * tier (Top / Good / Weak) on a shared metric axis, each row showing that tier's
 * sampled funds as dots, plus a box for the central range (p25–p75), a solid
 * median line and a dashed mean line. THIS fund is the white marker with a
 * dashed guide. Hover a dot to see which fund it is. PIT-only server data;
 * positions/medians come from the certified snapshot (never fabricated).
 */

const METRICS = [
  { key: 'cagr_3y', label: '3Y CAGR' },
  { key: 'cagr_5y', label: '5Y CAGR' },
  { key: 'sharpe_3y', label: '3Y Sharpe' },
  { key: 'sortino_3y', label: '3Y Sortino' },
  { key: 'alpha_3y', label: '3Y Alpha' },
  { key: 'rolling_consistency', label: 'Consistency' },
  { key: 'max_drawdown', label: 'Max Drawdown' },
  { key: 'volatility_3y', label: 'Volatility' },
  { key: 'ter_percent', label: 'Expense Ratio' },
  { key: 'tier_score', label: 'Tier Score' },
]

const TIER = {
  Top: { color: '#5CD68A' },
  Good: { color: '#7BA8D0' },
  Weak: { color: '#E89191' },
}
const ROWS = ['Top', 'Good', 'Weak']

const W = 900
const H = 432
const X0 = 78
const X1 = 792
const ROW_H = 88
const ROW_GAP = 22
const TOP_Y = 44

function statsFromCounts(counts, xMin, xMax, bins) {
  const total = counts.reduce((a, b) => a + b, 0)
  if (!total) return null
  const width = (xMax - xMin) / bins
  const val = (i) => xMin + (i + 0.5) * width
  let mean = 0
  for (let i = 0; i < bins; i += 1) mean += val(i) * counts[i]
  mean /= total
  const q = (p) => {
    const t = p * total
    let acc = 0
    for (let i = 0; i < bins; i += 1) { acc += counts[i]; if (acc >= t) return val(i) }
    return val(bins - 1)
  }
  return { mean, median: q(0.5), p25: q(0.25), p75: q(0.75) }
}

function Beeswarm({ data }) {
  const { x_min: xMin, x_max: xMax, bins, series, fund_value: fundValue, unit, tier_points: tierPoints } = data
  const span = (xMax - xMin) || 1
  const sx = (v) => X0 + ((v - xMin) / span) * (X1 - X0)
  const fmt = (v) => (Math.abs(v) >= 100 ? v.toFixed(0) : Math.abs(v) >= 10 ? v.toFixed(1) : v.toFixed(2))

  const stats = useMemo(() => {
    const by = {}
    for (const s of series) by[s.tier] = statsFromCounts(s.counts, xMin, xMax, bins)
    return by
  }, [series, xMin, xMax, bins])

  const ticks = [0, 0.25, 0.5, 0.75, 1].map((f) => xMin + f * span)
  const showFund = fundValue != null && Number.isFinite(fundValue) && fundValue >= xMin && fundValue <= xMax
  const fundX = showFund ? sx(fundValue) : null

  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="w-full" role="img" aria-label={`Beeswarm of ${data.metric_label} by Top, Good and Weak tier`}>
      {/* fund guide line across all rows */}
      {fundX != null && (
        <line x1={fundX} y1={TOP_Y - 14} x2={fundX} y2={TOP_Y + ROWS.length * (ROW_H + ROW_GAP) - ROW_GAP} stroke="rgba(255,255,255,0.35)" strokeWidth="1.5" strokeDasharray="4 4" />
      )}

      {ROWS.map((tier, ri) => {
        const midY = TOP_Y + ri * (ROW_H + ROW_GAP) + ROW_H / 2
        const st = stats[tier]
        const pts = tierPoints?.[tier] || []
        return (
          <g key={tier}>
            <text x={8} y={midY + 4} fontSize="12" fontWeight="700" fill={TIER[tier].color} fontFamily="var(--font-body)">{tier.toUpperCase()}</text>

            {/* central-range box (p25..p75) */}
            {st && (
              <>
                <rect
                  x={sx(st.p25)}
                  y={midY - 28}
                  width={Math.max(2, sx(st.p75) - sx(st.p25))}
                  height={56}
                  rx="6"
                  fill={TIER[tier].color}
                  fillOpacity="0.10"
                  stroke={TIER[tier].color}
                  strokeOpacity="0.25"
                />
                <line x1={sx(st.median)} y1={midY - 28} x2={sx(st.median)} y2={midY + 28} stroke={TIER[tier].color} strokeWidth="2" />
                <line x1={sx(st.mean)} y1={midY - 28} x2={sx(st.mean)} y2={midY + 28} stroke={TIER[tier].color} strokeWidth="1.5" strokeDasharray="4 3" opacity="0.8" />
              </>
            )}

            {/* dots (sampled funds), lane-offset so they don't collide */}
            {pts.map((p, i) => {
              const lane = (i % 5) - 2
              const y = midY + lane * 11
              const isFund = p.is_fund
              return (
                <circle
                  key={p.scheme_code || i}
                  cx={sx(p.value)}
                  cy={y}
                  r={isFund ? 7 : 5}
                  fill={isFund ? '#FFFFFF' : TIER[tier].color}
                  stroke={isFund ? TIER[tier].color : 'rgba(10,10,10,0.7)'}
                  strokeWidth={isFund ? 2.5 : 1}
                >
                  <title>{`${p.scheme_name} · ${fmt(p.value)}${unit}${isFund ? ' (this fund)' : ''}`}</title>
                </circle>
              )
            })}

            <text x={X1 + 12} y={midY - 6} fontSize="10" fill="#8A9CB5" fontFamily="var(--font-body)">Median &amp;</text>
            <text x={X1 + 12} y={midY + 8} fontSize="10" fill="#8A9CB5" fontFamily="var(--font-body)">central range</text>
          </g>
        )
      })}

      {/* x axis */}
      <line x1={X0} y1={H - 26} x2={X1} y2={H - 26} stroke="rgba(255,255,255,0.12)" />
      {ticks.map((t, i) => (
        <g key={i}>
          <line x1={sx(t)} y1={H - 26} x2={sx(t)} y2={H - 21} stroke="rgba(255,255,255,0.18)" />
          <text x={sx(t)} y={H - 8} fontSize="11" fill="#94A3B8" textAnchor="middle" fontFamily="var(--font-mono)">{fmt(t)}{unit}</text>
        </g>
      ))}
    </svg>
  )
}

export default function TierDistributionPanel({ schemeCode }) {
  const [metric, setMetric] = useState('cagr_3y')
  const [scope, setScope] = useState('all')
  const [state, setState] = useState({ status: 'loading', data: null })

  useEffect(() => {
    let alive = true
    setState({ status: 'loading', data: null })
    client.get(`/funds/${schemeCode}/distribution`, { params: { metric, scope } })
      .then((r) => { if (alive) setState({ status: 'ok', data: r.data }) })
      .catch(() => { if (alive) setState({ status: 'error', data: null }) })
    return () => { alive = false }
  }, [schemeCode, metric, scope])

  const d = state.data
  const hasData = state.status === 'ok' && d && d.total > 0

  return (
    <Panel
      title="Where it sits"
      subtitle={d?.as_of ? `Top vs Good vs Weak · ${d.metric_label} · ${d.as_of}` : 'Top vs Good vs Weak'}
      action={
        <div className="flex items-center gap-2">
          <select
            className="input-glass !w-auto !py-1 !text-[0.75rem]"
            aria-label="Metric"
            value={metric}
            onChange={(e) => setMetric(e.target.value)}
          >
            {METRICS.map((m) => <option key={m.key} value={m.key}>{m.label}</option>)}
          </select>
          <Button variant={scope === 'category' ? 'primary' : 'ghost'} size="sm" onClick={() => setScope(scope === 'all' ? 'category' : 'all')}>
            {scope === 'all' ? 'All funds' : 'My category'}
          </Button>
        </div>
      }
    >
      {state.status === 'loading' && <SkeletonLoader lines={6} />}
      {state.status === 'error' && <p className="text-[0.8rem] text-[#8A9CB5]">Distribution unavailable for this fund.</p>}

      {hasData && (
        <>
          <div className="mb-2 flex flex-wrap items-center gap-x-5 gap-y-1 text-[0.75rem]">
            {ROWS.map((t) => (
              <span key={t} className="inline-flex items-center gap-1.5 text-[#CBD2DC]">
                <span className="inline-block h-2.5 w-2.5 rounded-full" style={{ background: TIER[t].color }} />
                {t}
              </span>
            ))}
            <span className="inline-flex items-center gap-1.5 text-[#CBD2DC]">
              <span className="inline-block h-2.5 w-2.5 rounded-full bg-white" /> Your fund
            </span>
          </div>
          <Beeswarm data={d} />
          <p className="mt-1 text-[0.7rem] leading-relaxed text-[#8A9CB5]">
            Each dot is a fund at its {d.metric_label} value; the shaded box is that tier's central range
            (p25–p75), the solid line the median and the dashed line the mean. The white dot with the dashed
            guide is <span className="text-[#CBD2DC]">this fund</span>. Hover a dot for its name. Positions and
            medians come from the certified snapshot · {d.source}
          </p>
        </>
      )}

      {state.status === 'ok' && d && d.total === 0 && (
        <p className="text-[0.8rem] text-[#8A9CB5]">No scored peers on this metric in this scope. Try “All funds”.</p>
      )}
    </Panel>
  )
}
