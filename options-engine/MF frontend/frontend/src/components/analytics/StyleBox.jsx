import { useEffect, useState } from 'react'
import { getNavHistory } from '../../api/funds'
import { Panel, Badge, SkeletonLoader } from '../ui'
import { theme } from '../../lib/theme'

const CAP_ROWS = ['Large', 'Mid', 'Small']
const STYLE_COLS = ['Value', 'Blend', 'Growth']

function hasMarketCap(holdings) {
  const rows = holdings?.top_holdings || []
  return rows.some((h) => h.market_cap != null || h.cap_bucket != null || h.cap != null)
}

function hasStyle(holdings) {
  const rows = holdings?.top_holdings || []
  return rows.some((h) => h.style != null || h.style_bucket != null || h.investment_style != null)
}

/**
 * Best-effort 9-box style grid plus a since-inception strip.
 * The holdings source carries no market-cap or value/growth classification, so
 * the grid is shown as an explicit placeholder rather than an invented split.
 */
export default function StyleBox({ schemeCode, holdings, inceptionDate }) {
  const [nav, setNav] = useState(null)
  const [loading, setLoading] = useState(true)

  useEffect(() => {
    let alive = true
    setLoading(true)
    getNavHistory(schemeCode, 5, 'monthly')
      .then((r) => { if (alive) setNav(r.data) })
      .catch(() => { if (alive) setNav(null) })
      .finally(() => { if (alive) setLoading(false) })
    return () => { alive = false }
  }, [schemeCode])

  const capAvailable = hasMarketCap(holdings)
  const styleAvailable = hasStyle(holdings)
  const placeholder = !capAvailable || !styleAvailable

  const series = nav?.nav_history || []
  const covStart = series[0]?.date
  const covEnd = series[series.length - 1]?.date
  const gapDays = inceptionDate && covStart
    ? (new Date(covStart) - new Date(inceptionDate)) / (24 * 3600 * 1000)
    : null
  const coversInception = gapDays != null && Number.isFinite(gapDays) && Math.abs(gapDays) <= 45
  const years = inceptionDate
    ? (Date.now() - new Date(inceptionDate).getTime()) / (365.25 * 24 * 3600 * 1000)
    : null

  const cagr = (() => {
    if (!coversInception || series.length < 2) return null
    const spanYears = (new Date(covEnd) - new Date(covStart)) / (365.25 * 24 * 3600 * 1000)
    if (!(spanYears > 0)) return null
    const value = (series[series.length - 1].nav / series[0].nav) ** (1 / spanYears) - 1
    return Number.isFinite(value) ? value * 100 : null
  })()

  return (
    <Panel
      title="Portfolio Style"
      subtitle={holdings?.as_of_date ? `Holdings as of ${holdings.as_of_date}` : undefined}
      action={placeholder ? <Badge variant="default">Style classification unavailable</Badge> : null}
    >
      {/* 9-box grid */}
      <div className="overflow-x-auto">
        <table className="w-full border-collapse text-center text-xs" aria-label="Market-cap by style 9-box grid">
          <caption className="sr-only">Market-cap by style nine-box grid (placeholder — style classification unavailable)</caption>
          <thead>
            <tr>
              <th scope="col" className="w-16 px-2 py-1 text-left text-[10px] uppercase tracking-wider text-[#8A9CB5]">Cap \ Style</th>
              {STYLE_COLS.map((s) => (
                <th key={s} scope="col" className="px-2 py-1 text-[10px] uppercase tracking-wider text-[#8A9CB5]">{s}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {CAP_ROWS.map((cap) => (
              <tr key={cap}>
                <td className="border border-[rgba(255,255,255,0.06)] px-2 py-3 text-left text-[#94A3B8]">{cap}</td>
                {STYLE_COLS.map((s) => (
                  <td key={s} className="border border-[rgba(255,255,255,0.06)] px-2 py-3 text-[#8A9CB5]">—</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {placeholder && (
        <p className="mt-2 text-[10px] leading-relaxed text-[#8A9CB5]">
          Market-cap and value/growth classifications are not available from the current holdings source
          ({holdings?.sector_allocation?.source || 'fund disclosures'}), so no style split is shown.
        </p>
      )}

      {/* Since-inception strip */}
      <div className="mt-4 grid grid-cols-2 gap-3 border-t border-[rgba(255,255,255,0.06)] pt-3 sm:grid-cols-3">
        <div className="text-center">
          <div className="val-md">{inceptionDate || '—'}</div>
          <div className="mt-0.5 text-[10px] uppercase tracking-wider text-[#8A9CB5]">Inception date</div>
        </div>
        <div className="text-center">
          <div className="val-md">{years != null && Number.isFinite(years) ? `${years.toFixed(1)}y` : '—'}</div>
          <div className="mt-0.5 text-[10px] uppercase tracking-wider text-[#8A9CB5]">Fund age</div>
        </div>
        <div className="col-span-2 text-center sm:col-span-1">
          {loading ? (
            <SkeletonLoader lines={1} />
          ) : cagr != null ? (
            <>
              <div className="val-md" style={{ color: cagr >= 0 ? theme.positive.base : theme.negative.base }}>
                {cagr >= 0 ? '+' : ''}{cagr.toFixed(2)}%
              </div>
              <div className="mt-0.5 text-[10px] uppercase tracking-wider text-[#8A9CB5]">Since-inception CAGR</div>
            </>
          ) : (
            <>
              <div className="text-xs italic text-[#8A9CB5]">Data unavailable</div>
              <div className="mt-0.5 text-[10px] uppercase tracking-wider text-[#8A9CB5]" title={`History begins ${covStart || 'unknown'}; inception NAV not exposed`}>
                Since-inception CAGR
              </div>
            </>
          )}
        </div>
      </div>
      {!loading && cagr == null && (
        <p className="mt-2 text-[10px] text-[#8A9CB5]">
          Full NAV history is capped at 5 years, and the inception NAV is not exposed by the API, so a
          since-inception CAGR cannot be computed for funds older than the available window.
        </p>
      )}
    </Panel>
  )
}
