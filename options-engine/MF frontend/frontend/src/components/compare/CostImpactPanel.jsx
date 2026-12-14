import { theme } from '../../lib/theme'
import { CONTEXT_COLOR } from '../../lib/compareColors'

/**
 * CostImpactPanel — expense ratio per fund as a comparable bar with the category
 * median as a grey tick, the gap in basis points, and the compounded 5-year
 * rupee cost on ₹1,00,000. Cost is the one fully controllable variable, so it
 * gets a visual rather than a bare number.
 *
 * The ₹ figure is the fee drag on a flat ₹1,00,000 (`1 - (1 - ter)^5`) — an
 * approximation with its assumption stated, not a forecast.
 */

const NOTIONAL = 100000
const YEARS = 5

function feeDrag(ter) {
  if (ter == null) return null
  return NOTIONAL * (1 - Math.pow(1 - ter / 100, YEARS))
}

export default function CostImpactPanel({ funds = [], reference }) {
  const median = reference?.category_average?.ter_percent?.median ?? null
  if (!funds.length) return null

  const ters = funds.map(f => f.ter_percent).filter(v => v != null)
  const maxTer = ters.length ? Math.max(...ters, median ?? 0) : 1
  const pos = (v) => `${Math.max(0, Math.min(100, (v / (maxTer || 1)) * 100))}%`
  const drags = funds.map(f => feeDrag(f.ter_percent)).filter(v => v != null)
  const bestDrag = drags.length ? Math.min(...drags) : null

  return (
    <div>
      <div className="mb-1 flex items-center justify-between px-1 text-[0.6rem] uppercase tracking-wide text-[#8A9CB5]">
        <span />
        <span>Expense ratio</span>
      </div>

      <div className="space-y-3">
        {funds.map(f => {
          const ter = f.ter_percent
          const delta = ter != null && median != null ? (ter - median) * 100 : null
          const drag = feeDrag(ter)
          const cheapest = drag != null && bestDrag != null && Math.abs(drag - bestDrag) < 1e-6
          return (
            <div key={f.scheme_code}>
              <div className="flex items-center gap-3">
                <span className="w-[104px] shrink-0 truncate text-[0.7rem] text-[#94A3B8]" title={f.scheme_name}>
                  {f.amc_short_name || f.scheme_name}
                </span>
                <span className="relative h-4 flex-1">
                  <span className="absolute left-0 right-0 top-1/2 h-px" style={{ background: 'rgba(148,163,184,0.14)' }} />
                  {median != null && (
                    <span
                      className="absolute top-0 bottom-0 w-px"
                      style={{ left: pos(median), background: CONTEXT_COLOR, opacity: 0.7 }}
                      title={`Category median ${median.toFixed(2)}%`}
                    />
                  )}
                  <span
                    className="absolute left-0 top-1/2 h-2.5 -translate-y-1/2 rounded-[3px]"
                    style={{ width: pos(ter ?? 0), background: f.color, minWidth: 2, opacity: 0.9 }}
                  />
                </span>
                <span className="num w-[52px] shrink-0 text-right text-[0.75rem] font-semibold" style={{ color: f.color }}>
                  {ter == null ? '—' : `${ter.toFixed(2)}%`}
                </span>
              </div>
              <div className="mt-1 flex items-center justify-between gap-3 pl-[116px] text-[0.65rem]">
                <span style={{ color: delta == null ? theme.text.muted : delta <= 0 ? theme.positive.base : theme.negative.base }}>
                  {delta == null ? 'vs median unavailable' : `${delta > 0 ? '+' : ''}${delta.toFixed(0)} bps vs median`}
                </span>
                <span className="num" style={{ color: cheapest ? theme.positive.base : theme.text.secondary, fontWeight: cheapest ? 700 : 500 }}>
                  {drag == null ? '—' : `₹${Math.round(drag).toLocaleString('en-IN')} / 5Y`}
                </span>
              </div>
            </div>
          )
        })}
      </div>

      <p className="mt-3 text-[0.65rem] text-[#8A9CB5]">
        {median != null
          ? `Grey tick = category median TER ${median.toFixed(2)}%${reference?.n_peers ? ` · ${reference.n_peers} peers` : ''}. `
          : 'Category median TER unavailable. '}
        5-year cost is the compounded fee drag on a flat ₹1,00,000 — an approximation, not a forecast.
      </p>
    </div>
  )
}
