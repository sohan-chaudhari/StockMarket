import { useEffect, useState } from 'react'
import client from '../../api/client'
import { Panel, Badge, SkeletonLoader, Loader } from '../ui'
import DisclosureNote from '../DisclosureNote'
import { MetricBar } from './_shared'
import { pctColor } from './colors'
import {
  buildVerdict, buildDrivers, riskBand, formatMetric, metricLabel,
  quartileFromPercentile, driverColor, PILLAR_LABEL,
} from './qualityShared'
import { tierVariant, tierColor } from '../../lib/tier'
import { theme } from '../../lib/theme'

const QUARTILE_VARIANT = { 1: 'green', 2: 'blue', 3: 'amber', 4: 'red' }

function SemiGauge({ score, tier }) {
  const s = score != null && Number.isFinite(Number(score)) ? Math.max(0, Math.min(100, Number(score))) : null
  const pct = s ?? 0
  const R = 96
  const cx = 150
  const cy = 150
  const end = Math.PI * (pct / 100)
  const ex = cx - R * Math.cos(end)
  const ey = cy - R * Math.sin(end)
  const color = tierColor(tier)
  const track = `M ${cx - R} ${cy} A ${R} ${R} 0 0 1 ${cx + R} ${cy}`
  const value = s != null && pct > 0 ? `M ${cx - R} ${cy} A ${R} ${R} 0 0 1 ${ex} ${ey}` : ''
  return (
    <svg viewBox="0 0 300 208" className="mx-auto w-full max-w-[236px]" role="img" aria-label={`Tier score ${s ?? 'unavailable'} of 100${tier ? `, ${tier}` : ''}`}>
      <path d={track} fill="none" stroke="rgba(255,255,255,0.09)" strokeWidth="16" strokeLinecap="round" />
      {value && <path d={value} fill="none" stroke={color} strokeWidth="16" strokeLinecap="round" />}
      <text x={cx} y={cy - 36} textAnchor="middle" fontSize="46" fontWeight="700" fill="#E5E7EB" fontFamily="var(--font-mono)">
        {s != null ? s.toFixed(1) : '—'}
      </text>
      <text x={cx} y={cy - 12} textAnchor="middle" fontSize="12" fill="#8A9CB5" fontFamily="var(--font-body)">OUT OF 100</text>
      <text x={cx - R} y={cy + 22} textAnchor="middle" fontSize="11" fill="#8A9CB5" fontFamily="var(--font-mono)">0</text>
      <text x={cx + R} y={cy + 22} textAnchor="middle" fontSize="11" fill="#8A9CB5" fontFamily="var(--font-mono)">100</text>
      {tier && (
        <text x={cx} y={cy + 48} textAnchor="middle" fontSize="16" fontWeight="700" fill={color} fontFamily="var(--font-body)">{tier}</text>
      )}
    </svg>
  )
}

function FactCell({ label, value, sub, color }) {
  return (
    <div>
      <div className="label-xs">{label}</div>
      <div className="mt-0.5 text-[0.85rem] font-semibold" style={color ? { color } : undefined}>{value}</div>
      {sub && <div className="text-[0.7rem] text-[#8A9CB5]">{sub}</div>}
    </div>
  )
}

/**
 * Answer-first quality summary from GET /funds/<code>/quality-tier (ADR-028),
 * enriched with peer rank from GET /funds/<code>/peer-analysis.
 * Quality descriptor, not a return forecast; not a SEBI rating.
 */
export default function QualityHeader({ schemeCode, volatility3y }) {
  const [data, setData] = useState(null)
  const [peer, setPeer] = useState(null)
  const [status, setStatus] = useState('loading')
  const [peerStatus, setPeerStatus] = useState('loading')

  useEffect(() => {
    let alive = true
    setStatus('loading')
    setPeerStatus('loading')
    setData(null)
    setPeer(null)

    client.get(`/funds/${schemeCode}/quality-tier`)
      .then((r) => { if (alive) { setData(r.data); setStatus('ok') } })
      .catch((e) => {
        if (!alive) return
        setStatus(e?.response?.status === 503 ? 'unavailable' : 'error')
      })

    client.get(`/funds/${schemeCode}/peer-analysis`)
      .then((r) => { if (alive) { setPeer(r.data); setPeerStatus('ok') } })
      .catch((e) => {
        if (!alive) return
        setPeerStatus(e?.response?.status === 422 && e?.response?.data?.code === 'BELOW_MIN_PEERS'
          ? 'below'
          : 'unavailable')
      })

    return () => { alive = false }
  }, [schemeCode])

  if (status === 'loading') {
    return (
      <Panel title="Quality Summary">
        <SkeletonLoader lines={2} />
      </Panel>
    )
  }

  if (status === 'unavailable' || status === 'error' || !data) {
    return (
      <Panel
        title="Quality Summary"
        action={<Badge variant="default">{status === 'unavailable' ? 'Not certified' : 'Unavailable'}</Badge>}
      >
        <p className="text-[0.8rem] text-[#8A9CB5]">
          {status === 'unavailable'
            ? 'Quality tier data is not yet certified for this fund.'
            : 'Could not load quality tier for this fund.'}
        </p>
      </Panel>
    )
  }

  const tier = data.tier_display || data.tier
  const grouped = data.tier_display && data.tier_display !== data.tier
  const closure = data.closure_risk
  const closureFlag = closure?.flag
  const reliable = data.return_reliable
  const verdict = buildVerdict(data)
  const drivers = buildDrivers(peer)
  const risk = riskBand(volatility3y)
  const quartile = peer?.composite_percentile != null
    ? quartileFromPercentile(peer.composite_percentile)
    : null

  return (
    <Panel
      title="Quality Summary"
      subtitle={data.as_of_date ? `As of ${data.as_of_date}` : undefined}
      action={
        <div className="flex flex-wrap items-center justify-end gap-1.5">
          {tier && <Badge variant={tierVariant(tier)} size="md">{tier}</Badge>}
          {data.tier_score != null && <span className="val-md">{Number(data.tier_score).toFixed(1)}</span>}
          {grouped && <span className="text-[0.7rem] text-[#8A9CB5]">engine: {data.tier}</span>}
          {data.is_capped && <Badge variant="amber">capped</Badge>}
        </div>
      }
    >
      {/* ── Semi-circle score gauge (answer-first) ───────────── */}
      <SemiGauge score={data.tier_score} tier={tier} />
      <p className="mx-auto mt-1 max-w-[380px] text-center text-[0.85rem] font-medium leading-snug text-[#CBD2DC]">{verdict}</p>

      <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-2">
        <span className="inline-flex items-center gap-1.5 text-[0.8rem] text-[#94A3B8]">
          <span className="label-xs">Rating band</span>
          <Badge variant={tierVariant(tier)}>{tier || 'n/a'}</Badge>
          {data.tier_score != null && <span className="val-sm">{Number(data.tier_score).toFixed(1)} / 100</span>}
        </span>

        {/* Peer-rank ribbon */}
        {peerStatus === 'ok' && peer?.composite_rank != null ? (
          <span className="inline-flex flex-wrap items-center gap-1.5 rounded border border-[rgba(255,255,255,0.08)] px-2 py-1 text-[0.8rem] text-[#94A3B8]">
            <span className="font-mono font-semibold" style={{ color: pctColor(peer.composite_percentile) }}>
              #{peer.composite_rank} of {peer.n_peers}
            </span>
            <span aria-hidden="true">·</span>
            {quartile && <Badge variant={QUARTILE_VARIANT[quartile]}>Q{quartile}</Badge>}
            <span aria-hidden="true">·</span>
            <span className="font-mono tabular-nums" style={{ color: pctColor(peer.composite_percentile) }}>
              {peer.composite_percentile != null ? `${Number(peer.composite_percentile).toFixed(0)}th pct` : 'n/a'}
            </span>
          </span>
        ) : peerStatus === 'below' ? (
          <span className="text-[0.75rem] text-[#8A9CB5]">Peer rank unavailable — fewer than 8 peers in category</span>
        ) : peerStatus === 'unavailable' ? (
          <span className="text-[0.75rem] text-[#8A9CB5]">Peer rank unavailable</span>
        ) : (
          <Loader size={14} label="Loading peer rank…" />
        )}

        {/* Risk band (from 3Y volatility) */}
        {risk && (
          <span
            className="inline-flex items-center gap-1.5"
            title={`${risk.pct.toFixed(1)}% annualised 3Y volatility. Descriptive band, not the official SEBI riskometer.`}
          >
            <span className="label-xs">risk band (from 3Y volatility)</span>
            <Badge variant={risk.variant}>{risk.label}</Badge>
          </span>
        )}
      </div>

      {/* ── Rating-driver strip ──────────────────────────────── */}
      {drivers.length > 0 && (
        <div className="mt-4 rounded-lg border border-[rgba(255,255,255,0.06)]">
          <div className="border-b border-[rgba(255,255,255,0.06)] px-3 py-1.5 text-[0.7rem] font-semibold uppercase tracking-wider text-[#8A9CB5]">
            Top rating drivers · peer percentile → estimated tier contribution
          </div>
          <div className="divide-y divide-[rgba(255,255,255,0.04)]">
            {drivers.map((d) => (
              <div key={d.metric} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2 text-[0.8rem]">
                <span className="min-w-[110px] font-medium text-[#E5E7EB]">{metricLabel(d.metric)}</span>
                <span className="val-sm text-[#94A3B8]">{formatMetric(d.metric, d.value)}</span>
                <span className="inline-flex items-center gap-2">
                  <span className="font-mono text-[0.75rem] font-semibold" style={{ color: pctColor(d.percentile) }}>
                    {Number(d.percentile).toFixed(0)}th pct
                  </span>
                  <span className="w-16">
                    <MetricBar value={d.percentile} color={pctColor(d.percentile)} height={4} />
                  </span>
                </span>
                <span className="ml-auto inline-flex items-center gap-1.5">
                  <span className="font-mono text-[0.75rem] font-semibold tabular-nums" style={{ color: driverColor(d.contribution) }}>
                    {d.contribution.toFixed(1)} pts
                  </span>
                  <span className="text-[0.7rem] text-[#8A9CB5]">{PILLAR_LABEL[d.pillar]}</span>
                </span>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* ── Facts grid ───────────────────────────────────────── */}
      <div className="mt-4 grid grid-cols-2 gap-x-6 gap-y-3 border-t border-[rgba(255,255,255,0.06)] pt-3 sm:grid-cols-3">
        <FactCell label="Gate band" value={data.gate_band || '—'} />
        <FactCell label="Return reliability" value={reliable ? 'Return-reliable' : 'Risk screen only'} color={reliable ? theme.positive.base : theme.warning.base} />
        <FactCell label="Risk band" value={risk ? risk.label : '—'} sub="Based on 3Y volatility" />
        <FactCell label="Closure risk" value={closureFlag === 'AT_RISK' ? 'At risk' : closureFlag || 'No signal'} color={closureFlag === 'AT_RISK' ? theme.negative.base : undefined} />
        <FactCell
          label="Peer rank"
          value={peerStatus === 'ok' && peer?.composite_rank != null
            ? `#${peer.composite_rank} of ${peer.n_peers}`
            : peerStatus === 'below' ? 'n/a (<8 peers)' : 'Unavailable'}
        />
        <FactCell label="Tier score" value={data.tier_score != null ? `${Number(data.tier_score).toFixed(1)} / 100` : '—'} />
      </div>

      {(closure?.flag || data.veto_flags?.length > 0) && (
        <p className="mt-2 text-[0.75rem] text-[#8A9CB5]">
          {data.veto_flags?.length > 0 && <span className="text-[#E89191]">Flags: {data.veto_flags.join(', ')}. </span>}
          {closure?.disclosure}
        </p>
      )}

      <DisclosureNote className="mt-3" asOf={data.as_of_date} source="AMFI, NSE TRI, fund disclosures" />
    </Panel>
  )
}
