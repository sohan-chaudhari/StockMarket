import { theme } from '../../lib/theme'

/**
 * OverlapMatrix — how much two funds actually hold in common (look-through).
 *
 * A pairwise heatmap is the only form that reads well for 2–5 funds. The
 * headline rule of thumb: >60% overlap means you are largely duplicating the
 * same positions. Honest by construction — if the disclosures do not cover at
 * least two funds, we say so instead of plotting a fabricated number.
 */

function cellColor(pct) {
  if (pct == null) return { background: 'rgba(148,163,184,0.04)', color: theme.text.muted }
  const t = Math.max(0, Math.min(1, pct / 100))
  // amber → red as overlap rises; alpha encodes magnitude on a dark surface.
  const alpha = 0.06 + 0.5 * t
  const rgb = pct >= 60 ? '232,145,145' : pct >= 30 ? '201,180,115' : '92,214,138'
  return { background: `rgba(${rgb},${alpha})`, color: '#E5E7EB' }
}

function short(name, n = 16) {
  if (!name) return ''
  return name.length > n ? `${name.slice(0, n - 1)}…` : name
}

export default function OverlapMatrix({ result, funds = [], error }) {
  if (error || !result) {
    return (
      <p className="text-[0.75rem] text-[#8A9CB5]">
        {error || 'Holdings overlap needs at least two funds with disclosed portfolios for these schemes.'}
      </p>
    )
  }

  const pairwise = result.pairwise_overlaps || []
  const nameOf = (name) => {
    const f = funds.find(x => x.scheme_name === name)
    return f ? (f.amc_short_name || f.scheme_name) : name
  }
  // Build a lookup keyed by the fund names the API returns.
  const lookup = {}
  for (const p of pairwise) {
    lookup[`${p.fund_a}||${p.fund_b}`] = p.overlap_score_pct
    lookup[`${p.fund_b}||${p.fund_a}`] = p.overlap_score_pct
  }
  const names = funds.map(f => f.scheme_name).filter(n => pairwise.some(p => p.fund_a === n || p.fund_b === n))
  const label = result.redundancy_label

  return (
    <div>
      <div className="mb-2 flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <span className="text-[0.75rem] text-[#CBD2DC]">
          Portfolio redundancy <span className="num font-semibold">{result.portfolio_redundancy_score?.toFixed?.(0) ?? result.portfolio_redundancy_score}</span>/100
        </span>
        {label && (
          <span className="rounded px-1.5 py-0.5 text-[0.65rem] font-semibold uppercase"
            style={{ background: 'rgba(255,255,255,0.04)', color: /high/i.test(label) ? theme.negative.base : theme.text.secondary }}>
            {String(label).replace('_', ' ')}
          </span>
        )}
      </div>

      <div className="overflow-x-auto">
        <table className="border-collapse text-[0.7rem]" aria-label="Pairwise holdings overlap between funds">
          <thead>
            <tr>
              <th className="px-2 py-1" />
              {names.map(n => {
                const f = funds.find(x => x.scheme_name === n)
                return (
                  <th key={n} className="px-2 py-1 text-left font-semibold text-[#8A9CB5]" title={n}>
                    <span className="mr-1 inline-block h-1.5 w-1.5 rounded-full align-middle" style={{ background: f?.color || theme.text.muted }} />
                    {short(nameOf(n), 14)}
                  </th>
                )
              })}
            </tr>
          </thead>
          <tbody>
            {names.map(a => {
              const fa = funds.find(x => x.scheme_name === a)
              return (
                <tr key={a}>
                  <th className="px-2 py-1 text-right font-medium text-[#94A3B8]" title={a}>
                    <span className="mr-1 inline-block h-1.5 w-1.5 rounded-full align-middle" style={{ background: fa?.color || theme.text.muted }} />
                    {short(nameOf(a), 14)}
                  </th>
                {names.map(b => {
                  const same = a === b
                  const pct = same ? 100 : lookup[`${a}||${b}`]
                  return (
                    <td
                      key={b}
                      className="num px-2 py-1 text-center"
                      style={same ? { background: 'rgba(148,163,184,0.08)', color: theme.text.muted } : cellColor(pct)}
                      title={`${short(nameOf(a))} vs ${short(nameOf(b))}: ${pct == null ? 'no data' : `${pct}%`}`}
                    >
                      {same ? '—' : (pct == null ? '·' : `${pct}%`)}
                    </td>
                  )
                })}
              </tr>
              )
            })}
          </tbody>
        </table>
      </div>

      {(result.top_recurring_stocks?.length ?? 0) > 0 && (
        <p className="mt-2 text-[0.65rem] text-[#8A9CB5]">
          Most shared holdings:{' '}
          {result.top_recurring_stocks.slice(0, 5).map(s => (
            <span key={s.ticker} className="mr-2 text-[#94A3B8]">
              {s.stock_name} <span className="text-[#8A9CB5]">({s.n_funds})</span>
            </span>
          ))}
        </p>
      )}
      <p className="mt-1 text-[0.65rem] text-[#8A9CB5]">
        Look-through overlap of disclosed holdings · &gt;60% usually means two funds largely duplicate each other.
      </p>
    </div>
  )
}
