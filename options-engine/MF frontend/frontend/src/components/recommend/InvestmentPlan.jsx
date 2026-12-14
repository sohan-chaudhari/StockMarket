import { useMemo, useState } from 'react'
import { theme } from '../../lib/theme'
import { formatINR } from '../../lib/format'
import { sleeveLabel, sleeveLineColor, SLEEVE_ORDER } from '../../lib/recommendColors'

/**
 * InvestmentPlan — the amalgamation: *how much money goes where*, in rupees.
 *
 * The sleeve bar shows percentages; a user asking "if I invest ₹1 crore today,
 * what do I actually buy?" needs the tree in rupees — sleeve → sub-sleeve
 * (large/flexi/mid/small/index/foreign for equity) → fund. Everything is derived
 * from the stored weights, so nothing is invented.
 */

const PRESETS = [100000, 500000, 1000000, 10000000]

function subLabel(fund) {
  if (fund.sleeve === 'equity') return fund.sub_sleeve || 'Equity'
  return sleeveLabel(fund.sleeve)
}

export default function InvestmentPlan({ funds = [], amount, onAmountChange }) {
  const [local, setLocal] = useState(amount ?? 100000)
  const total = amount ?? local

  const tree = useMemo(() => {
    const bySleeve = new Map()
    for (const f of funds) {
      const w = Number(f.suggested_allocation_percent || 0)
      if (!w) continue
      const sleeve = f.sleeve || 'other'
      if (!bySleeve.has(sleeve)) bySleeve.set(sleeve, new Map())
      const subs = bySleeve.get(sleeve)
      const key = subLabel(f)
      if (!subs.has(key)) subs.set(key, [])
      subs.get(key).push({ ...f, weight: w })
    }
    const ordered = SLEEVE_ORDER.filter((s) => bySleeve.has(s))
    return ordered.map((sleeve) => {
      const subs = [...bySleeve.get(sleeve).entries()].map(([label, items]) => ({
        label,
        weight: items.reduce((a, b) => a + b.weight, 0),
        items: items.sort((a, b) => b.weight - a.weight),
      })).sort((a, b) => b.weight - a.weight)
      return {
        sleeve,
        weight: subs.reduce((a, b) => a + b.weight, 0),
        subs,
      }
    })
  }, [funds])

  if (!tree.length) {
    return (
      <div className="rounded-lg border border-[rgba(148,163,184,0.12)] bg-[rgba(255,255,255,0.02)] px-3 py-2.5">
        <div className="text-[0.7rem] font-semibold text-[#94A3B8]">Investment plan unavailable</div>
        <div className="mt-0.5 text-[0.65rem] text-[#8A9CB5]">
          No fund weights are stored for this session — regenerate to build the plan.
        </div>
      </div>
    )
  }

  const invested = tree.reduce((a, b) => a + b.weight, 0)

  return (
    <div>
      <div className="mb-3 flex flex-wrap items-end gap-3">
        <label className="text-[0.65rem] uppercase tracking-wide text-[#8A9CB5]">
          If you invest today
          <input
            type="text"
            inputMode="numeric"
            aria-label="Investment amount"
            className="input-glass mt-1 w-[180px] num"
            value={Number(total).toLocaleString('en-IN')}
            onChange={(e) => {
              const digits = e.target.value.replace(/[^0-9]/g, '')
              const v = Math.max(0, Number(digits) || 0)
              setLocal(v)
              onAmountChange?.(v)
            }}
          />
        </label>
        <div className="flex flex-wrap gap-1.5">
          {PRESETS.map((p) => (
            <button
              key={p}
              type="button"
              onClick={() => { setLocal(p); onAmountChange?.(p) }}
              className="rounded-full px-2.5 py-1 text-[0.65rem] font-medium"
              style={{
                background: total === p ? theme.accent.bgSoft : 'rgba(148,163,184,0.10)',
                color: total === p ? theme.accent.light : theme.text.secondary,
              }}
            >
              {formatINR(p, 0)}
            </button>
          ))}
        </div>
        <span className="text-[0.65rem] text-[#8A9CB5]">
          {invested < 99.5 ? `weights cover ${invested.toFixed(1)}% of the corpus` : 'fully allocated'}
        </span>
      </div>

      <div className="space-y-3">
        {tree.map((node) => (
          <div key={node.sleeve} className="rounded-lg border border-[rgba(148,163,184,0.10)] p-3">
            <div className="flex items-baseline justify-between gap-2">
              <span className="flex items-center gap-2">
                <span className="inline-block h-2.5 w-2.5 rounded-sm" style={{ background: sleeveLineColor(node.sleeve) }} />
                <span className="text-[0.8rem] font-semibold text-[#E5E7EB]">{sleeveLabel(node.sleeve)}</span>
                <span className="text-[0.65rem] text-[#8A9CB5]">{node.weight.toFixed(1)}%</span>
              </span>
              <span className="num text-[0.85rem] font-bold" style={{ color: sleeveLineColor(node.sleeve) }}>
                {formatINR(total * node.weight / 100, 0)}
              </span>
            </div>

            <div className="mt-2 space-y-2">
              {node.subs.map((sub) => {
                // A single sub-sleeve that merely repeats the sleeve name (debt /
                // gold / arbitrage) would duplicate the header — render the funds
                // directly instead.
                const redundant = node.subs.length === 1 && sub.label === sleeveLabel(node.sleeve)
                return (
                  <div key={sub.label} className={redundant ? '' : 'pl-3'}>
                    {!redundant && (
                      <div className="flex items-baseline justify-between gap-2 text-[0.7rem]">
                        <span className="text-[#94A3B8]">{sub.label}</span>
                        <span className="num text-[#8A9CB5]">
                          {sub.weight.toFixed(1)}% · {formatINR(total * sub.weight / 100, 0)}
                        </span>
                      </div>
                    )}
                    <div className="mt-1 space-y-1">
                      {sub.items.map((f) => (
                        <div key={f.scheme_id} className="flex items-center gap-2">
                          <span className="flex-1 truncate text-[0.7rem] text-[#CBD2DC]" title={f.scheme_name || f.fund_name}>
                            {f.scheme_name || f.fund_name}
                          </span>
                          <span className="num w-[64px] text-right text-[0.7rem] text-[#94A3B8]">
                            {f.weight.toFixed(1)}%
                          </span>
                          <span className="num w-[92px] text-right text-[0.75rem] font-semibold text-[#E5E7EB]">
                            {formatINR(total * f.weight / 100, 0)}
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>
                )
              })}
            </div>
          </div>
        ))}
      </div>

      <p className="mt-2 text-[0.65rem] text-[#8A9CB5]">
        Rupee amounts are the stored weights applied to the amount above — the same weights as the allocation bar, so the
        two always agree. Equity is split by sub-category (large / flexi / mid / small / index / foreign) to avoid holding
        the same exposure twice.
      </p>
    </div>
  )
}

