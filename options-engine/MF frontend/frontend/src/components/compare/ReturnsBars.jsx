import { CONTEXT_COLOR } from '../../lib/compareColors'

/**
 * ReturnsBars — trailing returns as one bar row per fund, per horizon, on a
 * zero-centred scale (negative returns go left). The category median is a grey
 * tick on every track and the benchmark is stated beneath each horizon, so the
 * comparison is "fund vs peers vs market" in one glance.
 *
 * Bars are zero-centred (the correct scale) rather than absolute magnitudes, so
 * a −3% year reads as a loss and a +20% year reads as five-times-larger gain.
 */

const PERIODS = [
  { key: 'cagr_1y', label: '1Y' },
  { key: 'cagr_3y', label: '3Y' },
  { key: 'cagr_5y', label: '5Y' },
]

function pct(v, d = 1) { return `${(v * 100).toFixed(d)}%` }

const MATERIAL_DELTA = 0.015 // 1.5pp between NAV-derived and stored CAGR

/** Funds whose stored (cache) trailing return differs materially from NAV. */
function storedMismatches(funds) {
  return funds.filter((f) => {
    const d = f.cagr_3y_stored
    return f.cagr_3y != null && d != null && Math.abs(f.cagr_3y - d) > MATERIAL_DELTA
  })
}

function storedDiffers(fund, key) {
  const stored = fund[`${key}_stored`]
  return fund[key] != null && stored != null && Math.abs(fund[key] - stored) > MATERIAL_DELTA
}

export default function ReturnsBars({ funds = [], reference }) {
  const catAvg = reference?.category_average || {}
  const bench = reference?.benchmark || {}
  const benchmarkCode = reference?.benchmark_code
  const mismatches = storedMismatches(funds)
  const mixedCategories = Boolean(reference?.mixed_categories)

  return (
    <div>
      <div className="mb-1 flex items-center justify-between px-1 text-[0.6rem] uppercase tracking-wide text-[#8A9CB5]">
        <span />
        <span>Fund returns</span>
      </div>

      {PERIODS.map((p) => {
        const median = catAvg[p.key]?.median ?? null
        const bm = bench[p.key] ?? null
        const nums = funds.map(f => f[p.key]).filter(v => v != null)
        if (median != null) nums.push(median)
        if (bm != null) nums.push(bm)
        if (!nums.length) {
          return (
            <div key={p.key} className="mb-4">
              <div className="text-[0.75rem] font-semibold text-[#94A3B8]">{p.label}</div>
              <div className="mt-1 text-[0.7rem] text-[#8A9CB5]">No data for this horizon.</div>
            </div>
          )
        }
        const lo = Math.min(0, ...nums)
        const hi = Math.max(0, ...nums)
        const span = hi - lo || 1
        const pos = (v) => `${((v - lo) / span) * 100}%`
        // A single median tick is only honest when every fund shares the cohort.
        const showMedian = median != null && !mixedCategories

        return (
          <div key={p.key} className="mb-4">
            <div className="mb-1.5 flex items-baseline justify-between">
              <span className="text-[0.75rem] font-semibold text-[#CBD2DC]">{p.label}</span>
              <span className="num text-[0.65rem] text-[#8A9CB5]">{pct(lo)} – {pct(hi)}</span>
            </div>

            <div className="space-y-1.5">
              {funds.map(f => {
                const v = f[p.key]
                if (v == null) {
                  return (
                    <div key={f.scheme_code} className="flex items-center gap-3">
                      <span className="w-[104px] shrink-0 truncate text-[0.7rem] text-[#8A9CB5]" title={f.scheme_name}>
                        {f.amc_short_name || f.scheme_name}
                      </span>
                      <span className="flex-1 text-[0.65rem] text-[#8A9CB5]">no data</span>
                      <span className="num w-[56px] shrink-0 text-right text-[0.7rem] text-[#8A9CB5]">—</span>
                    </div>
                  )
                }
                const zero = pos(0)
                const end = pos(v)
                const left = v >= 0 ? zero : end
                const width = `${Math.abs(((v - 0) / span) * 100)}%`
                return (
                  <div key={f.scheme_code} className="flex items-center gap-3">
                    <span className="w-[104px] shrink-0 truncate text-[0.7rem] text-[#94A3B8]" title={f.scheme_name}>
                      {f.amc_short_name || f.scheme_name}
                    </span>
                    <span className="relative h-4 flex-1">
                      {showMedian && (
                        <span
                          className="absolute top-0 bottom-0 w-px"
                          style={{ left: pos(median), background: CONTEXT_COLOR, opacity: 0.7 }}
                          title={`Category median ${pct(median)}`}
                        />
                      )}
                      <span className="absolute left-0 right-0 top-1/2 h-px" style={{ background: 'rgba(148,163,184,0.14)' }} />
                      <span
                        className="absolute top-1/2 -translate-y-1/2 rounded-[3px]"
                        style={{ left, width, height: 10, background: f.color, minWidth: 2, opacity: 0.9 }}
                      />
                    </span>
                    <span
                      className="num w-[56px] shrink-0 text-right text-[0.75rem] font-semibold"
                      style={{ color: f.color }}
                      title={storedDiffers(f, p.key)
                        ? `Stored metric ${pct(f[`${p.key}_stored`])} differs from the NAV-derived value`
                        : undefined}
                    >
                      {pct(v)}{storedDiffers(f, p.key) ? ' *' : ''}
                    </span>
                  </div>
                )
              })}
            </div>
            <div className="mt-1.5 text-[0.65rem] text-[#8A9CB5]">
              {showMedian && <>Category median {pct(median)} · </>}
              {bm != null
                ? <>Benchmark {benchmarkCode || ''}: <span className="num text-[#94A3B8]">{pct(bm)}</span></>
                : 'Benchmark unavailable for this category'}
            </div>
          </div>
        )
      })}

      <p className="mt-1 text-[0.65rem] text-[#8A9CB5]">
        Returns are derived from NAV history — the same source as the Growth-of-₹10,000 chart, so the two always agree.{' '}
        {mixedCategories
          ? 'These funds span more than one category, so the single category-median tick is omitted — each fund\u2019s percentile is within its own category.'
          : `Grey tick = category median${reference?.n_peers ? ` (${reference.n_peers} peers)` : ''}.`}{' '}
        Past performance does not guarantee future results.
      </p>
      {mismatches.length > 0 && (
        <p className="mt-1 text-[0.65rem] text-[#C9B473]">
          * The stored metric differs from NAV by more than 1.5pp for {mismatches.map(m => m.amc_short_name || m.scheme_name).join(', ')} —
          this is a known metrics-cache discrepancy under review; the NAV value is shown here.
        </p>
      )}
    </div>
  )
}

