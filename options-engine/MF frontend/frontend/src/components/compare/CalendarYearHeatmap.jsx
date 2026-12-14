import { theme } from '../../lib/theme'

/**
 * CalendarYearHeatmap — funds × calendar years for 2–5 funds, diverging around
 * 0% (green = positive, red = negative; darker = larger magnitude). The
 * "discrete annual" convention shows consistency and bear-market behaviour that
 * a single CAGR cannot. Series come from the aligned compare-series endpoint.
 */

function cellStyle(v, maxAbs) {
  if (v == null) return { background: 'rgba(148,163,184,0.04)', color: theme.text.muted }
  const t = maxAbs > 0 ? Math.min(1, Math.abs(v) / maxAbs) : 0
  const alpha = 0.08 + 0.5 * t
  return v >= 0
    ? { background: `rgba(92,214,138,${alpha})`, color: theme.positive.light }
    : { background: `rgba(232,145,145,${alpha})`, color: theme.negative.light }
}

export default function CalendarYearHeatmap({ years = [], series = {}, benchmark = null, benchmarkCode, funds = [] }) {
  const allValues = [
    ...funds.flatMap((f) => series[f.scheme_code] || []),
    ...(benchmark || []),
  ].filter((v) => v != null)
  const maxAbs = allValues.length ? Math.max(...allValues.map((v) => Math.abs(v))) : 0

  if (!years.length || !funds.length) {
    return <p className="text-[0.75rem] text-[#8A9CB5]">No calendar-year data for this set.</p>
  }

  return (
    <div className="overflow-x-auto">
      <table className="w-full border-collapse text-[0.75rem]" aria-label="Calendar-year returns by fund">
        <thead>
          <tr>
            <th className="sticky left-0 z-10 px-2 py-1 text-left font-semibold text-[#8A9CB5]" style={{ background: theme.background.card }}>
              Fund
            </th>
            {years.map((y) => (
              <th key={y} className="px-2 py-1 text-right font-semibold text-[#8A9CB5]">{y}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {funds.map((f) => (
            <tr key={f.scheme_code}>
              <td className="sticky left-0 z-10 max-w-[180px] truncate px-2 py-1" style={{ background: theme.background.card }}>
                <span className="mr-1.5 inline-block h-2 w-2 rounded-full align-middle" style={{ background: f.color }} />
                <span className="align-middle text-[#CBD2DC]" title={f.scheme_name}>
                  {f.amc_short_name || f.scheme_name}
                </span>
              </td>
              {years.map((y, i) => {
                const v = series[f.scheme_code]?.[i] ?? null
                return (
                  <td
                    key={y}
                    className="num px-2 py-1 text-right"
                    style={cellStyle(v, maxAbs)}
                    title={`${f.scheme_name} ${y}: ${v == null ? 'no data' : `${v.toFixed(2)}%`}`}
                  >
                    {v == null ? '—' : `${v.toFixed(1)}%`}
                  </td>
                )
              })}
            </tr>
          ))}
          {benchmark && (
            <tr style={{ background: 'rgba(255,255,255,0.015)' }}>
              <td className="sticky left-0 z-10 px-2 py-1 text-[0.65rem] uppercase tracking-wide text-[#8A9CB5]" style={{ background: theme.background.card }}>
                {benchmarkCode || 'Benchmark'}
              </td>
              {years.map((y, i) => (
                <td key={y} className="num px-2 py-1 text-right text-[#94A3B8]">
                  {benchmark[i] == null ? '—' : `${Number(benchmark[i]).toFixed(1)}%`}
                </td>
              ))}
            </tr>
          )}
        </tbody>
      </table>
      <p className="mt-2 text-[0.65rem] text-[#8A9CB5]">
        Calendar-year return (%) · green = positive, red = negative, darker = larger magnitude.
      </p>
    </div>
  )
}
