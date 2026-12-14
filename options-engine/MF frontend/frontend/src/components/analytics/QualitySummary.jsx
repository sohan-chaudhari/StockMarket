import { Panel, Badge, SkeletonLoader } from '../ui'
import DisclosureNote from '../DisclosureNote'
import { useQualityTier, usePeerAnalysis, qualityTierStatus, peerAnalysisStatus } from '../../lib/fundQueries'
import { MetricBar } from './_shared'
import { pctColor } from './colors'
import {
  buildVerdict, buildDrivers, riskBand, formatMetric, metricLabel,
  quartileFromPercentile, driverColor, PILLAR_LABEL,
} from './qualityShared'
import { tierVariant, tierColor } from '../../lib/tier'
import { theme } from '../../lib/theme'

/**
 * QualitySummary — the single answer-first hero (merges the former Quality
 * Summary gauge and the Verdict pillar cards so the score is stated once).
 * One `quality-tier` fetch + one `peer-analysis` fetch drive:
 *   · a semi-circle score gauge (overall tier score)
 *   · a polar area of the five certified pillars
 *   · the verdict sentence, peer-rank ribbon and risk band
 *   · the top rating drivers, the facts grid, the pillar verdicts and the red flags
 */

const PILLAR_ORDER = ['downside', 'consistency', 'risk_adjusted', 'cost', 'data_capacity']
const PILLAR_VERDICT = {
  downside: [[65, 'Strong downside control vs peers'], [50, 'Peer-average downside control'], [0, 'Weaker downside control than peers']],
  consistency: [[65, 'Consistent rolling returns'], [50, 'Mixed consistency'], [0, 'Inconsistent returns']],
  risk_adjusted: [[65, 'Strong risk-adjusted returns'], [50, 'Peer-average risk-adjusted returns'], [0, 'Weak risk-adjusted returns']],
  cost: [[65, 'Low relative cost'], [50, 'Peer-average cost'], [0, 'High relative cost']],
  data_capacity: [[65, 'Deep history and capacity'], [50, 'Adequate history and capacity'], [0, 'Thin history / capacity']],
}

const pillarVerdict = (p, s) => {
  if (s == null) return 'Insufficient data'
  for (const [floor, text] of PILLAR_VERDICT[p]) if (s >= floor) return text
  return 'Insufficient data'
}
const pillarColor = (s) => (s == null ? '#8A9CB5' : s >= 67.5 ? '#5CD68A' : s >= 32.5 ? '#7BA8D0' : '#E89191')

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
    <svg viewBox="0 0 300 208" className="w-full max-w-[236px]" role="img" aria-label={`Tier score ${s ?? 'unavailable'} of 100${tier ? `, ${tier}` : ''}`}>
      <path d={track} fill="none" stroke="rgba(255,255,255,0.09)" strokeWidth="16" strokeLinecap="round" />
      {value && <path d={value} fill="none" stroke={color} strokeWidth="16" strokeLinecap="round" />}
      <text x={cx} y={cy - 36} textAnchor="middle" fontSize="46" fontWeight="700" fill="#E5E7EB" fontFamily="var(--font-mono)">{s != null ? s.toFixed(1) : '—'}</text>
      <text x={cx} y={cy - 12} textAnchor="middle" fontSize="12" fill="#8A9CB5" fontFamily="var(--font-body)">OUT OF 100</text>
      <text x={cx - R} y={cy + 22} textAnchor="middle" fontSize="11" fill="#8A9CB5" fontFamily="var(--font-mono)">0</text>
      <text x={cx + R} y={cy + 22} textAnchor="middle" fontSize="11" fill="#8A9CB5" fontFamily="var(--font-mono)">100</text>
      {tier && <text x={cx} y={cy + 48} textAnchor="middle" fontSize="16" fontWeight="700" fill={color} fontFamily="var(--font-body)">{tier}</text>}
    </svg>
  )
}

function PolarArea({ pillars, tier, score }) {
  const items = [
    ['downside', 'Downside'], ['consistency', 'Consistency'], ['risk_adjusted', 'Risk-adj'],
    ['cost', 'Cost'], ['data_capacity', 'Data/cap'],
  ]
  const cx = 190
  const cy = 178
  const R = 104
  const step = (Math.PI * 2) / items.length
  const gap = 0.05
  const pt = (ang, r) => [cx + Math.cos(ang) * r, cy + Math.sin(ang) * r]
  const wedge = (i, frac) => {
    if (frac <= 0) return ''
    const a0 = -Math.PI / 2 + i * step + gap / 2
    const a1 = -Math.PI / 2 + (i + 1) * step - gap / 2
    const r = R * Math.min(1, frac)
    const [x0, y0] = pt(a0, r)
    const [x1, y1] = pt(a1, r)
    return `M ${cx} ${cy} L ${x0} ${y0} A ${r} ${r} 0 0 1 ${x1} ${y1} Z`
  }
  return (
    <svg viewBox="0 0 380 356" className="w-full max-w-[400px]" role="img" aria-label="Tier pillars polar area chart">
      {[0.25, 0.5, 0.75, 1].map((f) => <circle key={f} cx={cx} cy={cy} r={R * f} fill="none" stroke="rgba(255,255,255,0.06)" />)}
      {items.map(([k, label], i) => {
        const raw = pillars?.[k]
        const s = raw != null && Number.isFinite(Number(raw)) ? Math.max(0, Math.min(100, Number(raw))) : null
        const am = -Math.PI / 2 + (i + 0.5) * step
        const [lx, ly] = pt(am, R + 40)
        return (
          <g key={k}>
            <path d={wedge(i, 1)} fill="rgba(255,255,255,0.03)" />
            <path d={wedge(i, (s ?? 0) / 100)} fill={pillarColor(s)} fillOpacity="0.9" />
            <text x={lx} y={ly} textAnchor="middle" fontSize="11" fill="#CBD2DC" fontFamily="var(--font-body)">{label}</text>
            <text x={lx} y={ly + 14} textAnchor="middle" fontSize="11" fill="#94A3B8" fontFamily="var(--font-mono)">{s != null ? s.toFixed(1) : '—'}</text>
          </g>
        )
      })}
      <circle cx={cx} cy={cy} r="36" fill="#0A0A0A" stroke="rgba(255,255,255,0.12)" />
      <text x={cx} y={cy - 2} textAnchor="middle" fontSize="13" fontWeight="700" fill={tierColor(tier)} fontFamily="var(--font-body)">{tier || '—'}</text>
      <text x={cx} y={cy + 16} textAnchor="middle" fontSize="16" fontWeight="700" fill="#E5E7EB" fontFamily="var(--font-mono)">{score != null ? Number(score).toFixed(1) : '—'}</text>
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

export default function QualitySummary({ schemeCode, volatility3y }) {
  // Shared, cached queries: the same `quality-tier` and `peer-analysis` reads are issued by
  // `FundCard` (and `KeyMetricsPanel` for peers). Before, each component fetched independently
  // with raw `client.get`, so the page made three of each. Now one request serves them all.
  const qtQuery = useQualityTier(schemeCode)
  const peerQuery = usePeerAnalysis(schemeCode)

  const data = qtQuery.data ?? null
  const peer = peerQuery.data ?? null
  const status = qualityTierStatus(qtQuery)
  const peerStatus = peerAnalysisStatus(peerQuery)

  if (status === 'loading') {
    return <Panel title="Quality Summary"><SkeletonLoader lines={6} /></Panel>
  }
  if (status !== 'ok' || !data) {
    return (
      <Panel title="Quality Summary" action={<Badge variant="default">{status === 'unavailable' ? 'Not certified' : 'Unavailable'}</Badge>}>
        <p className="text-[0.8rem] text-[#8A9CB5]">
          {status === 'unavailable'
            ? 'Quality tier data is not yet certified for this fund.'
            : 'Could not load the quality tier for this fund.'}
        </p>
      </Panel>
    )
  }

  const tier = data.tier_display || data.tier
  const closure = data.closure_risk
  const closureFlag = closure?.flag
  const reliable = data.return_reliable
  const verdict = buildVerdict(data)
  const drivers = buildDrivers(peer)
  const risk = riskBand(volatility3y)
  const quartile = peer?.composite_percentile != null ? quartileFromPercentile(peer.composite_percentile) : null
  const pillars = data.pillars || {}
  const veto = data.veto_flags || []
  const grouped = data.tier_display && data.tier_display !== data.tier

  return (
    <Panel
      title="Quality Summary"
      subtitle={data.as_of_date ? `Certified risk-adjusted tier · as of ${data.as_of_date}` : 'Certified risk-adjusted tier'}
      action={<Badge variant={tierVariant(tier)} size="md">{tier}{data.tier_score != null ? ` · ${Number(data.tier_score).toFixed(1)}` : ''}</Badge>}
    >
      {/* hero: gauge + polar area */}
      <div className="grid grid-cols-1 items-center gap-4 lg:grid-cols-2">
        <div className="flex justify-center"><SemiGauge score={data.tier_score} tier={tier} /></div>
        <div className="flex justify-center"><PolarArea pillars={pillars} tier={tier} score={data.tier_score} /></div>
      </div>

      <p className="mx-auto mt-1 max-w-[560px] text-center text-[0.85rem] font-medium leading-snug text-[#CBD2DC]">{verdict}</p>

      <div className="mt-3 flex flex-wrap items-center justify-center gap-x-3 gap-y-2">
        {peerStatus === 'ok' && peer?.composite_rank != null ? (
          <span className="inline-flex flex-wrap items-center gap-1.5 rounded border border-[rgba(255,255,255,0.08)] px-2 py-1 text-[0.8rem] text-[#94A3B8]">
            <span className="font-mono font-semibold" style={{ color: pctColor(peer.composite_percentile) }}>#{peer.composite_rank} of {peer.n_peers}</span>
            <span aria-hidden="true">·</span>
            {quartile && <Badge variant={{ 1: 'green', 2: 'blue', 3: 'amber', 4: 'red' }[quartile]}>Q{quartile}</Badge>}
            <span aria-hidden="true">·</span>
            <span className="font-mono tabular-nums" style={{ color: pctColor(peer.composite_percentile) }}>
              {peer.composite_percentile != null ? `${Number(peer.composite_percentile).toFixed(0)}th pct` : 'n/a'}
            </span>
          </span>
        ) : peerStatus === 'below' ? (
          <span className="text-[0.75rem] text-[#8A9CB5]">Peer rank unavailable — fewer than 8 peers in category</span>
        ) : peerStatus === 'unavailable' ? (
          <span className="text-[0.75rem] text-[#8A9CB5]">Peer rank unavailable</span>
        ) : null}
        {risk && (
          <span className="inline-flex items-center gap-1.5" title={`${risk.pct.toFixed(1)}% annualised 3Y volatility. Descriptive band, not the official SEBI riskometer.`}>
            <span className="label-xs">risk band (from 3Y volatility)</span>
            <Badge variant={risk.variant}>{risk.label}</Badge>
          </span>
        )}
        {grouped && <span className="text-[0.7rem] text-[#8A9CB5]">engine: {data.tier}</span>}
      </div>

      {/* drivers */}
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
                  <span className="font-mono text-[0.75rem] font-semibold" style={{ color: pctColor(d.percentile) }}>{Number(d.percentile).toFixed(0)}th pct</span>
                  <span className="w-16"><MetricBar value={d.percentile} color={pctColor(d.percentile)} height={4} /></span>
                </span>
                <span className="ml-auto inline-flex items-center gap-1.5">
                  <span className="font-mono text-[0.75rem] font-semibold tabular-nums" style={{ color: driverColor(d.contribution) }}>{d.contribution.toFixed(1)} pts</span>
                  <span className="text-[0.7rem] text-[#8A9CB5]">{PILLAR_LABEL[d.pillar]}</span>
                </span>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* pillar verdicts */}
      <div className="mt-4 grid grid-cols-1 gap-x-6 gap-y-0 sm:grid-cols-2">
        {PILLAR_ORDER.map((p) => {
          const raw = pillars[p]
          const s = raw != null && Number.isFinite(Number(raw)) ? Number(raw) : null
          return (
            <div key={p} className="flex items-baseline justify-between gap-3 border-b border-[rgba(255,255,255,0.05)] py-1.5">
              <span className="text-[0.8rem] font-medium text-[#CBD2DC]">{PILLAR_LABEL[p]}</span>
              <span className="text-right text-[0.8rem] text-[#94A3B8]">{pillarVerdict(p, s)}</span>
            </div>
          )
        })}
      </div>

      {/* facts grid */}
      <div className="mt-4 grid grid-cols-2 gap-x-6 gap-y-3 border-t border-[rgba(255,255,255,0.06)] pt-3 sm:grid-cols-3">
        <FactCell label="Gate band" value={data.gate_band || '—'} />
        <FactCell label="Return reliability" value={reliable ? 'Return-reliable' : 'Risk screen only'} color={reliable ? theme.positive.base : theme.warning.base} />
        <FactCell label="Risk band" value={risk ? risk.label : '—'} sub="Based on 3Y volatility" />
        <FactCell label="Closure risk" value={closureFlag === 'AT_RISK' ? 'At risk' : closureFlag || 'No signal'} color={closureFlag === 'AT_RISK' ? theme.negative.base : undefined} />
        <FactCell label="Peer rank" value={peerStatus === 'ok' && peer?.composite_rank != null ? `#${peer.composite_rank} of ${peer.n_peers}` : peerStatus === 'below' ? 'n/a (<8 peers)' : 'Unavailable'} />
        <FactCell label="Tier score" value={data.tier_score != null ? `${Number(data.tier_score).toFixed(1)} / 100` : '—'} />
      </div>

      {(closureFlag || veto.length > 0) && (
        <p className="mt-2 text-[0.75rem] text-[#8A9CB5]">
          {veto.length > 0 && <span className="text-[#E89191]">Flags: {veto.join(', ').replace(/_/g, ' ')}. </span>}
          {closure?.disclosure}
        </p>
      )}

      <DisclosureNote className="mt-3" asOf={data.as_of_date} source="AMFI, NSE TRI, fund disclosures" />
    </Panel>
  )
}
