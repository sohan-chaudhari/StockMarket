import { useEffect, useMemo, useState } from 'react'
import { exploreRecommendations } from '../../api/recommendations'
import { theme } from '../../lib/theme'
import { Badge, EmptyState, Loader } from '../ui'
import { sleeveColor, sleeveLabel, SLEEVE_ORDER } from '../../lib/recommendColors'
import { fmtMetric } from '../../lib/compareMetrics'

/**
 * ExplorePanel — "what if I want a gilt fund / a small cap / a debt fund that
 * fits me?" The *same* certified PIT tier screen and investor-fit engine as the
 * plan, filtered to a sleeve or a canonical category.
 *
 * This is deliberately separate from the Plan: the plan is the constructed
 * portfolio; this is the universe, browsable. Mixing them was the source of the
 * "why does Best Funds disagree with my allocation?" confusion.
 */

const SUB_CATEGORIES = {
  equity: [
    { key: 'equity_large_cap', label: 'Large Cap' },
    { key: 'equity_flexi_cap', label: 'Flexi Cap' },
    { key: 'equity_multi_cap', label: 'Multi Cap' },
    { key: 'equity_mid_cap', label: 'Mid Cap' },
    { key: 'equity_small_cap', label: 'Small Cap' },
    { key: 'equity_index', label: 'Index' },
    { key: 'equity_elss', label: 'ELSS' },
  ],
  debt: [
    { key: 'debt_liquid', label: 'Liquid' },
    { key: 'debt_ultra_short', label: 'Ultra Short' },
    { key: 'debt_short_duration', label: 'Short Duration' },
    { key: 'debt_corporate_bond', label: 'Corporate Bond' },
    { key: 'debt_gilt', label: 'Gilt' },
    { key: 'debt_banking_psu', label: 'Banking & PSU' },
  ],
  gold: [{ key: 'commodity_gold', label: 'Gold' }],
  arbitrage: [{ key: 'hybrid_arbitrage', label: 'Arbitrage' }],
}

export default function ExplorePanel({ initialSleeve = 'equity' }) {
  const [sleeve, setSleeve] = useState(initialSleeve)
  const [categoryKey, setCategoryKey] = useState('')
  const [state, setState] = useState({ loading: true, data: null, error: '' })

  useEffect(() => {
    let cancelled = false
    setState((s) => ({ ...s, loading: true, error: '' }))
    exploreRecommendations({ sleeve, category_key: categoryKey || undefined, top_n: 12 })
      .then((r) => { if (!cancelled) setState({ loading: false, data: r.data, error: '' }) })
      .catch((err) => {
        if (!cancelled) {
          setState({ loading: false, data: null, error: err?.response?.data?.error || 'Explore unavailable.' })
        }
      })
    return () => { cancelled = true }
  }, [sleeve, categoryKey])

  const subs = useMemo(() => SUB_CATEGORIES[sleeve] || [], [sleeve])

  return (
    <div>
      <div className="mb-3 flex flex-wrap items-center gap-2">
        {SLEEVE_ORDER.filter((s) => s !== 'other').map((s) => {
          const on = sleeve === s
          return (
            <button
              key={s}
              type="button"
              aria-pressed={on}
              onClick={() => { setSleeve(s); setCategoryKey('') }}
              className="rounded-full px-3 py-1 text-[0.75rem] font-medium transition-colors"
              style={{
                background: on ? sleeveColor(s) : 'rgba(148,163,184,0.10)',
                color: on ? '#0B0B0B' : theme.text.secondary,
              }}
            >
              {sleeveLabel(s)}
            </button>
          )
        })}
        <select
          className="input-glass ml-auto max-w-[220px] cursor-pointer"
          aria-label="Filter by sub-category"
          value={categoryKey}
          onChange={(e) => setCategoryKey(e.target.value)}
        >
          <option value="">All {sleeveLabel(sleeve).toLowerCase()} categories</option>
          {subs.map((c) => (
            <option key={c.key} value={c.key}>{c.label}</option>
          ))}
        </select>
      </div>

      {state.loading && (
        <div className="flex justify-center py-8">
          <Loader size={36} label="Loading recommendations…" showLabel />
        </div>
      )}

      {!state.loading && state.error && (
        <EmptyState title="Explore is unavailable" reason={state.error} />
      )}

      {!state.loading && !state.error && (state.data?.funds || []).length === 0 && (
        <EmptyState
          title="No funds in this sleeve"
          reason={`No fund in the ${sleeveLabel(sleeve).toLowerCase()} sleeve has a certified quality tier yet — try another sleeve or category.`}
        />
      )}

      {!state.loading && !state.error && (state.data?.funds || []).length > 0 && (
        <>
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-[0.75rem]" aria-label={`Funds in the ${sleeveLabel(sleeve)} sleeve with tier and investor fit`}>
              <thead>
                <tr>
                  <th className="px-2 py-1 text-left font-semibold text-[#8A9CB5]">Fund</th>
                  <th className="px-2 py-1 text-left font-semibold text-[#8A9CB5]">Category</th>
                  <th className="px-2 py-1 text-right font-semibold text-[#8A9CB5]">Tier</th>
                  <th className="px-2 py-1 text-right font-semibold text-[#8A9CB5]">Fit</th>
                  <th className="px-2 py-1 text-right font-semibold text-[#8A9CB5]">3Y CAGR</th>
                  <th className="px-2 py-1 text-right font-semibold text-[#8A9CB5]">Sharpe</th>
                  <th className="px-2 py-1 text-right font-semibold text-[#8A9CB5]">TER</th>
                </tr>
              </thead>
              <tbody>
                {state.data.funds.map((f) => (
                  <tr key={f.scheme_id} className="border-b border-[rgba(148,163,184,0.07)]">
                    <td className="max-w-[240px] truncate px-2 py-1.5" title={f.fund_name}>
                      <span className="mr-1.5 inline-block h-2 w-2 rounded-full align-middle" style={{ background: sleeveColor(f.sleeve) }} />
                      <span className="align-middle text-[#CBD2DC]">{f.fund_name}</span>
                    </td>
                    <td className="px-2 py-1.5 text-[#8A9CB5]">{f.sebi_category}</td>
                    <td className="px-2 py-1.5 text-right">
                      <Badge size="sm" variant={f.tier === 'Top' ? 'green' : f.tier === 'Good' ? 'blue' : 'default'}>
                        {f.tier_display || f.tier}{f.tier_score != null ? ` ${Math.round(f.tier_score)}` : ''}
                      </Badge>
                    </td>
                    <td className="num px-2 py-1.5 text-right text-[#7BA8D0]">{f.investor_fit_score?.toFixed?.(0) ?? '—'}</td>
                    <td className="num px-2 py-1.5 text-right text-[#CBD2DC]">{fmtMetric('cagr_3y', f.cagr_3y)}</td>
                    <td className="num px-2 py-1.5 text-right text-[#CBD2DC]">{fmtMetric('sharpe_3y', f.sharpe_3y)}</td>
                    <td className="num px-2 py-1.5 text-right text-[#CBD2DC]">{fmtMetric('ter_percent', f.ter_percent)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="mt-2 text-[0.65rem] text-[#8A9CB5]">
            {state.data.disclosure} Tier as of {state.data.tier_as_of || '—'} · {state.data.n_candidates} candidates
            {state.data.category_key ? ` · ${state.data.category_key}` : ''}.
          </p>
        </>
      )}
    </div>
  )
}
