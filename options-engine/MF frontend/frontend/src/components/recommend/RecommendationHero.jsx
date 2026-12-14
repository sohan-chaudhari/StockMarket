import { theme } from '../../lib/theme'
import { Badge } from '../ui'
import { sleeveLineColor, sleeveLabel } from '../../lib/recommendColors'
import { formatINR } from '../../lib/format'

/**
 * RecommendationHero — the answer-first header, in the Fund Detail / Compare
 * idiom: what this portfolio is, whether it is on track, and the single thing the
 * investor should know (a shortfall, or the hedge that is doing work).
 *
 * Everything shown comes from the stored session: the personalisation assessment,
 * the sleeve scorecard, the goal simulation and the construction layer.
 */

function SleeveCard({ sleeve, target, realised, fundCount }) {
  const color = sleeveLineColor(sleeve)
  return (
    <div
      className="relative overflow-hidden rounded-lg border p-3"
      style={{ borderColor: 'rgba(148,163,184,0.12)', background: theme.background.secondary }}
    >
      <span className="absolute inset-y-0 left-0 w-1" style={{ background: color }} />
      <div className="pl-2">
        <div className="flex items-baseline justify-between gap-2">
          <span className="text-[0.8rem] font-semibold text-[#E5E7EB]">{sleeveLabel(sleeve)}</span>
          <span className="num text-[0.85rem] font-bold" style={{ color }}>
            {(realised * 100).toFixed(0)}%
          </span>
        </div>
        <div className="mt-1 flex items-center justify-between text-[0.65rem] text-[#8A9CB5]">
          <span>target {(target * 100).toFixed(0)}%</span>
          <span>{fundCount} fund{fundCount === 1 ? '' : 's'}</span>
        </div>
        <div className="mt-1.5 h-1.5 overflow-hidden rounded" style={{ background: 'rgba(148,163,184,0.12)' }}>
          <span className="block h-full rounded" style={{ width: `${Math.min(realised * 100, 100)}%`, background: color }} />
        </div>
      </div>
    </div>
  )
}

export default function RecommendationHero({ allocation, funds = [] }) {
  if (!allocation) return null
  const p = allocation.personalisation || {}
  const policy = allocation.policy || {}
  const goal = allocation.goal || {}
  const hedge = allocation.hedge
  const sleeves = (policy.sleeves || []).filter((s) => s.realised > 0 || s.target > 0)
  const bySleeve = {}
  for (const f of funds) {
    const s = f.sleeve || 'other'
    bySleeve[s] = (bySleeve[s] || 0) + 1
  }
  const prob = goal.prob_of_success != null ? Math.round(goal.prob_of_success * 100) : null
  const fan = goal.terminal_percentiles || {}
  const band = p.band ? p.band[0].toUpperCase() + p.band.slice(1) : null
  const probLabel = goal.metric === 'required_cagr'
    ? 'probability of meeting the required CAGR'
    : 'probability of reaching the target'

  const parts = []
  if (band) parts.push(`${band} plan`)
  if (sleeves.length) parts.push(`${sleeves.length} sleeves`)
  if (fan['50'] != null) parts.push(`projected ${formatINR(fan['50'], 0)} median`)
  if (prob != null) parts.push(`${prob}% ${probLabel}`)

  const shortfall = p.shortfall
  const headline = shortfall
    ? `This goal needs about ${(shortfall.required_cagr * 100).toFixed(1)}% a year but the ${p.band} band plans for ${(shortfall.planning_return * 100).toFixed(1)}% — the levers are below rather than taking more risk.`
    : hedge && hedge.vol_reduction_pct > 0
      ? `The defensive sleeves cut portfolio volatility by ${hedge.vol_reduction_pct.toFixed(1)}pp versus the same book without them.`
      : 'The mix is built to the stated risk band; the scorecard below shows target versus realised.'

  return (
    <section id="verdict" className="mb-4 animate-fade-in">
      <div
        className="mb-3 rounded-lg border border-[rgba(148,163,184,0.1)] px-4 py-3"
        style={{ background: 'linear-gradient(135deg, rgba(74,127,179,0.10), rgba(143,166,196,0.05))' }}
      >
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-[0.6rem] font-semibold uppercase tracking-wide text-[#8A9CB5]">The short answer</span>
          {p.tolerance != null && (
            <Badge size="sm" variant="default">tolerance {p.tolerance}/10 · capacity {p.capacity}/10</Badge>
          )}
          {p.band_source && (
            <span className="text-[0.6rem] text-[#8A9CB5]">band set by {p.band_source}</span>
          )}
        </div>
        <div className="mt-1 text-[0.95rem] font-medium text-[#E5E7EB]">
          {parts.length ? parts.join(' · ') : 'Portfolio ready.'}
        </div>
        <p className="mt-1 text-[0.8rem] text-[#94A3B8]">{headline}</p>
      </div>

      {sleeves.length > 0 && (
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
          {sleeves.map((s) => (
            <SleeveCard
              key={s.sleeve}
              sleeve={s.sleeve}
              target={s.target}
              realised={s.realised}
              fundCount={bySleeve[s.sleeve] || 0}
            />
          ))}
        </div>
      )}
    </section>
  )
}


