import { useMemo, useRef, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Link } from 'react-router-dom'
import client from '../api/client'
import { Badge, Button } from './ui'
import { tierVariant } from '../lib/tier'
import { formatCroresNumber } from '../lib/format'

/**
 * FundRail — the fixed left panel of the Fund Detail page (Tickertape-style):
 * identity, NAV + day move, a mini NAV sparkline, the actions, an "at a glance"
 * fact list (value + as-of, never a congested one-liner) and a radar of the
 * certified tier pillars. The right column scrolls; this rail does not.
 */

function Spark({ points }) {
  const [hover, setHover] = useState(null)
  const ref = useRef(null)
  const W = 320
  const H = 120
  const PADT = 10
  const PADB = 20
  if (!points || points.length < 2) return <div className="h-[120px]" />
  const vals = points.map((p) => p.nav)
  const min = Math.min(...vals)
  const max = Math.max(...vals)
  const span = (max - min) || 1
  const x = (i) => (i / (points.length - 1)) * W
  const y = (v) => H - PADB - ((v - min) / span) * (H - PADT - PADB)
  let d = `M ${x(0)} ${y(vals[0])}`
  for (let i = 1; i < vals.length; i += 1) d += ` L ${x(i)} ${y(vals[i])}`
  const up = vals[vals.length - 1] >= vals[0]
  const stroke = up ? '#5CD68A' : '#E89191'

  const onMove = (e) => {
    const rect = ref.current?.getBoundingClientRect()
    if (!rect || rect.width === 0) return
    const rel = (e.clientX - rect.left) / rect.width
    const i = Math.round(rel * (points.length - 1))
    setHover(Math.max(0, Math.min(points.length - 1, i)))
  }
  const hi = hover != null ? points[hover] : null
  const hx = hover != null ? x(hover) : 0
  const hy = hover != null ? y(vals[hover]) : 0

  return (
    <div
      ref={ref}
      className="relative mt-1"
      onMouseMove={onMove}
      onMouseLeave={() => setHover(null)}
    >
      <svg viewBox={`0 0 ${W} ${H}`} className="w-full" role="img" aria-label="NAV trend">
        <defs>
          <linearGradient id="sparkFill" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor={stroke} stopOpacity="0.28" />
            <stop offset="100%" stopColor={stroke} stopOpacity="0" />
          </linearGradient>
        </defs>
        <path d={`${d} L ${W} ${H - PADB} L 0 ${H - PADB} Z`} fill="url(#sparkFill)" />
        <path d={d} fill="none" stroke={stroke} strokeWidth="2" strokeLinejoin="round" />
        <circle cx={x(vals.length - 1)} cy={y(vals[vals.length - 1])} r="3" fill={stroke} stroke="#0A0A0A" strokeWidth="1.5" />
        {hover != null && (
          <g>
            <line x1={hx} y1={PADT - 6} x2={hx} y2={H - PADB} stroke="rgba(203,210,220,0.5)" strokeWidth="1" strokeDasharray="3 3" />
            <line x1={0} y1={hy} x2={W} y2={hy} stroke="rgba(203,210,220,0.5)" strokeWidth="1" strokeDasharray="3 3" />
            <circle cx={hx} cy={hy} r="3.5" fill="#0A0A0A" stroke={stroke} strokeWidth="2" />
          </g>
        )}
      </svg>
      {hi && (
        <div
          className="pointer-events-none absolute -top-1 rounded-md border border-[rgba(255,255,255,0.12)] bg-[#111111] px-2 py-1 text-[0.7rem] shadow-lg"
          style={{ left: `${Math.min(Math.max((hx / W) * 100, 6), 74)}%` }}
        >
          <div className="font-mono text-[#E5E7EB]">₹{Number(hi.nav).toFixed(2)}</div>
          <div className="text-[#8A9CB5]">{hi.date}</div>
        </div>
      )}
    </div>
  )
}

function TierBand({ score }) {
  const bands = [['Weak', 0, 32.5, '#E89191'], ['Good', 32.5, 67.5, '#7BA8D0'], ['Top', 67.5, 100, '#5CD68A']]
  const s = score != null && Number.isFinite(Number(score)) ? Math.max(0, Math.min(100, Number(score))) : null
  const W = 320
  const H = 46
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="w-full" role="img" aria-label="Tier position on the 0-100 score">
      {bands.map(([label, from, to, color]) => {
        const x0 = (from / 100) * W
        const x1 = (to / 100) * W
        return (
          <g key={label}>
            <rect x={x0 + 1} y={10} width={Math.max(0, x1 - x0 - 2)} height={16} rx="4" fill={color} fillOpacity="0.85" />
            <text x={(x0 + x1) / 2} y={40} textAnchor="middle" fontSize="10" fill="#94A3B8" fontFamily="var(--font-body)">{label}</text>
          </g>
        )
      })}
      {s != null && (
        <g>
          <polygon points={`${(s / 100) * W - 4},2 ${(s / 100) * W + 4},2 ${(s / 100) * W},10`} fill="#FFFFFF" />
          <line x1={(s / 100) * W} y1={8} x2={(s / 100) * W} y2={28} stroke="#FFFFFF" strokeWidth="2" />
        </g>
      )}
    </svg>
  )
}

function Fact({ value, label, sub }) {
  return (
    <div className="flex items-baseline justify-between gap-3 border-b border-[rgba(255,255,255,0.05)] py-1.5">
      <span className="text-[0.8rem] text-[#8A9CB5]">{label}</span>
      <span className="text-right">
        <span className="font-mono text-[0.85rem] font-semibold text-[#E5E7EB]">{value}</span>
        {sub && <span className="ml-1 text-[0.7rem] text-[#8A9CB5]">{sub}</span>}
      </span>
    </div>
  )
}

export default function FundRail({ fund, schemeCode, inWatch, onToggleWatch }) {
  /* Cached by scheme code. The weekly NAV series for a fund does not change while someone is browsing, so re-requesting it every time this rail mounts (it sits on the fund page) was pure waste. */
  const navQuery = useQuery({
    queryKey: ['fund-nav', String(schemeCode)],
    queryFn: async () => (
      await client.get(`/funds/${schemeCode}/nav-history`, { params: { years: 5, resample: 'weekly' } })
    ).data?.nav_history || [],
    staleTime: 10 * 60 * 1000,
  })
  const nav = navQuery.data ?? null

  const { last, prev } = useMemo(() => {
    const p = nav || []
    return { last: p[p.length - 1], prev: p[p.length - 2] }
  }, [nav])
  const dayPct = last && prev && prev.nav ? ((last.nav - prev.nav) / prev.nav) * 100 : null
  const up = dayPct == null ? true : dayPct >= 0
  const tier = fund.tier_display || fund.tier

  const aum = fund.aum?.quality_status === 'VERIFIED_OFFICIAL' && fund.aum?.value_crores > 0
    ? formatCroresNumber(fund.aum.value_crores) : '—'
  const ter = fund.ter?.quality_status === 'VERIFIED_OFFICIAL' && fund.ter_percent != null
    ? `${Number(fund.ter_percent).toFixed(2)}%` : '—'
  const cagr3 = fund.metrics?.cagr_3y != null ? `${(Number(fund.metrics.cagr_3y) * 100).toFixed(1)}%` : '—'
  const consistency = fund.metrics?.rolling_consistency != null ? Number(fund.metrics.rolling_consistency).toFixed(2) : '—'
  const sharpe3 = fund.metrics?.sharpe_3y != null ? Number(fund.metrics.sharpe_3y).toFixed(2) : '—'

  return (
    <div className="flex flex-col gap-3">
      {/* identity */}
      <div>
        <h1 className="m-0 text-[1.35rem] font-semibold leading-tight text-[#E5E7EB]">{fund.scheme_name}</h1>
        <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[0.8rem] text-[#94A3B8]">
          {fund.amc_name && (
            <Link to={`/amc/${encodeURIComponent(fund.amc_name)}`} className="no-underline transition-colors hover:text-[#7BA8D0]">
              {fund.amc_name}
            </Link>
          )}
          <span>·</span>
          <span>{fund.category_label || fund.sebi_category}</span>
          {fund.plan_type && <><span>·</span><span>{fund.plan_type}</span></>}
        </div>
      </div>

      {/* NAV + mini chart */}
      <div className="rounded-xl border border-[rgba(255,255,255,0.07)] bg-[rgba(255,255,255,0.02)] px-3 pb-2 pt-3">
        <div className="flex items-baseline gap-2">
          <span className="font-mono text-2xl font-bold text-[#E5E7EB]">{last?.nav != null ? `₹${Number(last.nav).toFixed(2)}` : '—'}</span>
          {dayPct != null && (
            <span className="font-mono text-[0.8rem] font-semibold" style={{ color: up ? '#5CD68A' : '#E89191' }}>
              {up ? '▲' : '▼'} {Math.abs(dayPct).toFixed(2)}%
            </span>
          )}
        </div>
        <div className="mt-1 text-[0.7rem] text-[#8A9CB5]">{last?.date ? `NAV as of ${last.date}` : 'NAV history unavailable'}</div>
        <Spark points={nav} />
      </div>

      {/* actions */}
      <div className="flex flex-wrap gap-1.5">
        <Button variant={inWatch ? 'primary' : 'ghost'} size="sm" onClick={onToggleWatch}>
          {inWatch ? 'In watchlist' : 'Watchlist'}
        </Button>
        <Button variant="ghost" size="sm" onClick={() => window.location.assign(`/compare?codes=${schemeCode}`)}>Compare</Button>
        <Button variant="ghost" size="sm" onClick={() => window.dispatchEvent(new CustomEvent('leverage:assistant-open'))}>Ask AI</Button>
      </div>

      {/* at a glance */}
      <div>
        <div className="mb-1 text-[0.7rem] font-semibold uppercase tracking-wider text-[#8A9CB5]">At a glance</div>
        <Fact value={cagr3} label="3Y CAGR" />
        <Fact value={sharpe3} label="3Y Sharpe" />
        <Fact value={consistency} label="Consistency" />
        <Fact value={aum} label="AUM (₹ Cr)" sub={fund.aum?.as_of_date ? `as of ${fund.aum.as_of_date}` : ''} />
        <Fact value={ter} label="Expense ratio" sub={fund.ter?.as_of_date ? `as of ${fund.ter.as_of_date}` : ''} />
      </div>

      {/* tier position */}
      <div>
        <div className="mb-1 flex items-center justify-between">
          <span className="text-[0.7rem] font-semibold uppercase tracking-wider text-[#8A9CB5]">Tier position</span>
          {tier && <Badge variant={tierVariant(tier)}>{tier}{fund.tier_score != null ? ` · ${Number(fund.tier_score).toFixed(1)}` : ''}</Badge>}
        </div>
        <TierBand score={fund.tier_score} />
      </div>

      <Button variant="ghost" onClick={() => window.print()}>Download card</Button>
    </div>
  )
}
