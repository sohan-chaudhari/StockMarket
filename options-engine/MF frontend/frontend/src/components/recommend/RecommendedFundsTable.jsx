import { Link } from 'react-router-dom'
import { Badge, EmptyState, Panel } from '../ui'
import { tierShort, tierVariant } from '../../lib/tier'
import { theme } from '../../lib/theme'

/**
 * The authoritative fund list for the saved plan.
 *
 * Deliberately a compact table, not another card grid: the recommendation's
 * first job is to answer "what am I being recommended, at what weight?".
 * Every value comes from the persisted session; nothing is recalculated here.
 */

const pct = (v, d = 1) => (v == null ? '—' : `${Number(v).toFixed(d)}%`)
const num = (v, d = 2) => (v == null ? '—' : Number(v).toFixed(d))

function reasonFor(fund) {
  // Never use `action_guidance.why` here: it is a Start/Pause/Exit instruction,
  // not a selection rationale. The full reason is rendered with a two-line clamp
  // so the table stays compact without inventing a shorter claim.
  const text = fund.selection_reason || fund.explanation_text || ''
  if (text) return text
  const role = fund.sub_sleeve || fund.sleeve || 'portfolio'
  const tier = fund.tier_display || fund.tier
  const bits = [`Selected as the ${role} exposure`]
  if (fund.suggested_allocation_percent != null) bits.push(`at ${Number(fund.suggested_allocation_percent).toFixed(1)}%`)
  if (tier) bits.push(`on the certified ${tier} tier${fund.tier_score != null ? ` (${Math.round(fund.tier_score)}/100)` : ''}`)
  if (fund.investor_fit_score != null) bits.push(`with investor fit ${Math.round(fund.investor_fit_score)}/100`)
  return `${bits.join(' ')}.`
}

export default function RecommendedFundsTable({ funds = [] }) {
  if (!funds.length) {
    return (
      <Panel title="Recommended funds" subtitle="The authoritative plan book">
        <EmptyState
          title="No funds in this plan"
          reason="Regenerate the plan, or complete the investor profile if generation was quality-only."
        />
      </Panel>
    )
  }

  const total = funds.reduce((s, f) => s + Number(f.suggested_allocation_percent || 0), 0)

  return (
    <Panel
      title="Recommended funds"
      subtitle="Saved weights · certified quality · cost"
      action={<Badge size="sm">{funds.length} funds · {total.toFixed(1)}% allocated</Badge>}
      bodyClassName="px-0 pb-0"
      bodyFlush
    >
      <div className="overflow-x-auto">
        <table className="matrix-table reco-funds" aria-label="Recommended funds in the saved plan">
          <caption className="sr-only">
            Recommended funds with sleeve, weight, certified quality tier, three-year
            return, Sharpe, expense ratio and selection reason. Fund names link to
            the fund page.
          </caption>
          <thead>
            <tr>
              <th scope="col" style={{ width: 36, textAlign: 'right' }}>#</th>
              <th scope="col" style={{ minWidth: 250 }}>Fund</th>
              <th scope="col" style={{ width: 84 }}>Tier</th>
              <th scope="col" style={{ width: 92, textAlign: 'right' }}>Weight</th>
              <th scope="col" style={{ width: 116, textAlign: 'right' }}>3Y / Sharpe</th>
              <th scope="col" style={{ width: 64, textAlign: 'right' }}>TER</th>
              <th scope="col" style={{ minWidth: 200 }} className="hidden xl:table-cell">Why</th>
            </tr>
          </thead>
          <tbody>
            {funds.map((f, i) => {
              const tier = f.tier_display || f.tier
              const hasWeight = f.suggested_allocation_percent != null
              const weight = hasWeight ? Number(f.suggested_allocation_percent) : null
              const role = [f.instrument_label || f.sub_sleeve, f.sleeve].filter(Boolean).join(' · ')
              return (
                <tr key={f.scheme_id ?? f.scheme_code ?? i}>
                  <td className="num" style={{ textAlign: 'right', color: theme.text.muted }}>{i + 1}</td>
                  <td>
                    <Link
                      to={`/funds/${f.scheme_code}`}
                      className="block truncate font-medium text-[#E5E7EB] hover:text-[#7BA8D0]"
                      title={f.scheme_name || f.fund_name}
                    >
                      {f.scheme_name || f.fund_name || `#${f.scheme_id}`}
                    </Link>
                    <div className="truncate text-[0.7rem]" style={{ color: theme.text.muted }}>
                      {role || f.amc || f.sebi_category || '—'}
                    </div>
                  </td>
                  <td>
                    {tier ? (
                      <Badge size="sm" variant={tierVariant(tier)}>
                        {tierShort(tier)}{f.tier_score != null ? ` · ${Math.round(f.tier_score)}` : ''}
                      </Badge>
                    ) : '—'}
                  </td>
                  <td className="num" style={{ textAlign: 'right', color: '#7BA8D0' }}>
                    {hasWeight ? `${weight.toFixed(1)}%` : '—'}
                    {hasWeight && (
                      <div className="ml-auto mt-1 h-1 w-12 overflow-hidden rounded" style={{ background: 'rgba(148,163,184,0.12)' }}>
                        <span className="block h-full rounded" style={{ width: `${Math.min(weight, 100)}%`, background: '#4A7FB3' }} />
                      </div>
                    )}
                  </td>
                  <td className="num" style={{ textAlign: 'right', color: theme.text.secondary }}>
                    <div>{pct(f.cagr_3y)}</div>
                    <div className="text-[0.65rem]" style={{ color: theme.text.muted }}>Sharpe {num(f.sharpe_3y)}</div>
                  </td>
                  <td className="num" style={{ textAlign: 'right', color: theme.text.secondary }}>{pct(f.ter_percent, 2)}</td>
                  <td className="hidden text-[0.7rem] xl:table-cell" style={{ color: theme.text.secondary }} title={reasonFor(f)}>
                    <div className="reco-reason">{reasonFor(f)}</div>
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
      <p className="px-5 py-3 text-[0.7rem] leading-relaxed" style={{ color: theme.text.muted }}>
        Weights are the persisted plan. A blank metric means it was not available — never a
        fabricated zero. Tier is a category-relative quality/risk screen, not a forecast.
      </p>
    </Panel>
  )
}
