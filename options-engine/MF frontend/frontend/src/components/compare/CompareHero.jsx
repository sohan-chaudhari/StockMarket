import { theme } from '../../lib/theme'
import { tierColor } from '../../lib/tier'
import { Badge } from '../ui'
import { fmtMetric, shortName } from '../../lib/compareMetrics'

/**
 * CompareHero — answer-first header: who each fund is, and who wins what.
 *
 * Colour identity comes from the pinned order (compareColors) and is reused by
 * every chart on the page, so a fund is the same colour everywhere.
 */

const CARD_FACTS = [
  { key: 'cagr_3y', label: '3Y CAGR' },
  { key: 'sharpe_3y', label: 'Sharpe' },
  { key: 'volatility_3y', label: 'Volatility' },
  { key: 'ter_percent', label: 'TER' },
]

function fmt(v) {
  if (v == null) return '—'
  if (Math.abs(v) >= 1000) return `₹${Math.round(v).toLocaleString('en-IN')} cr`
  return v.toFixed(2)
}

function TierChip({ tier, display, score }) {
  if (!tier && !display) {
    return <span className="text-[0.65rem] text-[#8A9CB5]">Unrated</span>
  }
  const color = tierColor(tier || display)
  return (
    <span
      className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[0.65rem] font-semibold"
      style={{ background: 'rgba(255,255,255,0.04)', color }}
      title={score != null ? `Certified tier score ${Number(score).toFixed(1)}/100` : 'Certified quality tier'}
    >
      <span className="inline-block h-1.5 w-1.5 rounded-full" style={{ background: color }} />
      {display || tier}
      {score != null && <span className="font-normal opacity-80">{Number(score).toFixed(0)}</span>}
    </span>
  )
}

export default function CompareHero({ funds, metrics, reference, onOpen }) {
  if (!funds?.length) return null

  // Wins per fund across the ranked metrics (ignores metrics with no winner).
  const tied = []
  for (const f of funds) tied.push({ f, wins: [], count: 0 })
  for (const m of metrics) {
    if (m.winner == null) continue
    const row = tied.find(t => String(t.f.scheme_code) === String(m.winner))
    if (row) { row.count += 1; row.wins.push(m.display_name) }
  }
  const ranked = [...tied].sort((a, b) => b.count - a.count)
  const top = ranked[0]
  const runnerUp = ranked[1]
  const dims = tied.reduce((n, t) => n + t.count, 0)

  let verdict
  if (!top || top.count === 0) {
    verdict = 'No single fund leads across the compared dimensions — the set is split evenly.'
  } else if (runnerUp && runnerUp.count === top.count) {
    verdict = `Split decision: ${shortName(top.f.scheme_name, 26)} and ${shortName(runnerUp.f.scheme_name, 26)} each lead ${top.count} of ${dims} dimensions.`
  } else {
    verdict = `${shortName(top.f.scheme_name, 30)} leads ${top.count} of ${dims} compared dimensions${top.wins.length ? ` (strongest on ${top.wins.slice(0, 3).join(', ')})` : ''}.`
  }

  return (
    <section className="mb-4 animate-fade-in">
      <div
        className="mb-3 rounded-lg border border-[rgba(148,163,184,0.1)] px-4 py-3"
        style={{ background: 'linear-gradient(135deg, rgba(74,127,179,0.10), rgba(143,166,196,0.05))' }}
      >
        <div className="text-[0.6rem] font-semibold uppercase tracking-wide text-[#8A9CB5]">The short answer</div>
        <div className="mt-1 text-[0.95rem] font-medium text-[#E5E7EB]">{verdict}</div>
      </div>

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-5">
        {funds.map((f, i) => {
          const wins = tied.find(t => t.f === f)?.count ?? 0
          return (
            <div
              key={f.scheme_code}
              className="relative overflow-hidden rounded-lg border p-3"
              style={{ borderColor: 'rgba(148,163,184,0.1)', background: theme.background.secondary }}
            >
              <span className="absolute inset-y-0 left-0 w-1" style={{ background: f.color }} />
              <div className="pl-2">
                <div className="flex items-start justify-between gap-2">
                  <button
                    type="button"
                    onClick={() => onOpen?.(f.scheme_code)}
                    className="min-w-0 flex-1 border-none bg-transparent p-0 text-left"
                  >
                    <div className="truncate text-[0.85rem] font-semibold text-[#E5E7EB]" title={f.scheme_name}>
                      {shortName(f.scheme_name, 30)}
                    </div>
                    <div className="mt-0.5 truncate text-[0.65rem] text-[#8A9CB5]">
                      {f.amc_short_name || f.amc_name || '—'}
                      {f.plan_type ? ` · ${f.plan_type}` : ''}
                    </div>
                  </button>
                  {wins > 0 && (
                    <Badge variant={i === 0 ? 'green' : 'default'} size="sm">{wins}×</Badge>
                  )}
                </div>

                <div className="mt-1.5">
                  <TierChip tier={f.tier} display={f.tier_display} score={f.tier_score} />
                </div>

                <div className="mt-2 grid grid-cols-2 gap-x-3 gap-y-1">
                  {CARD_FACTS.map(fact => (
                    <div key={fact.key} className="flex items-baseline justify-between gap-1">
                      <span className="text-[0.65rem] text-[#8A9CB5]">{fact.label}</span>
                      <span className="num text-[0.75rem] font-semibold text-[#CBD2DC]">
                        {fmtMetric(fact.key, f.metrics?.[fact.key] ?? f[fact.key] ?? null)}
                      </span>
                    </div>
                  ))}
                  <div className="col-span-2 mt-0.5 flex items-baseline justify-between gap-1 border-t border-[rgba(255,255,255,0.05)] pt-1">
                    <span className="text-[0.65rem] text-[#8A9CB5]">AUM</span>
                    <span className="num text-[0.75rem] font-semibold text-[#CBD2DC]">{fmt(f.aum_crores)}</span>
                  </div>
                </div>

                {(f.minimum_sip_amount != null || f.exit_load) && (
                  <div className="mt-1.5 flex flex-wrap gap-x-2 gap-y-0.5 text-[0.6rem] text-[#8A9CB5]">
                    {f.minimum_sip_amount != null && (
                      <span>Min SIP ₹{Number(f.minimum_sip_amount).toLocaleString('en-IN')}</span>
                    )}
                    {f.exit_load && (
                      <span className="truncate" title={f.exit_load}>Exit load: {String(f.exit_load).slice(0, 30)}</span>
                    )}
                  </div>
                )}
              </div>
            </div>
          )
        })}
      </div>

      {reference?.category_label && (
        <p className="mt-2 text-[0.65rem] text-[#8A9CB5]">
          Peer context: <span className="text-[#94A3B8]">{reference.category_label}</span>
          {reference.plan_type ? ` · ${reference.plan_type}` : ''}
          {reference.n_peers ? ` · ${reference.n_peers} peers` : ''}
          {reference.as_of ? ` · as of ${reference.as_of}` : ''}
          {reference.benchmark_code ? ` · benchmark ${reference.benchmark_code}` : ''}
        </p>
      )}
    </section>
  )
}
