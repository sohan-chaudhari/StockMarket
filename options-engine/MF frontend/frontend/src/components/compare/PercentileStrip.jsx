import { theme } from '../../lib/theme'
import { fmtMetric } from '../../lib/compareMetrics'

/**
 * PercentileStrip — a universe-percentile dot-strip with quartile bands, one row
 * per metric, made readable without the tooltip:
 *
 *  • the 0–100 axis carries ticks at 0/25/50/75/100 so the band edges are gridlines;
 *  • every dot is labelled with its **percentile**, and the row shows the **raw
 *    value** (so "82nd percentile" is never mistaken for "82% return");
 *  • the tooltip carries the **rank "#k of n"**, the cohort (category + plan) and
 *    the as-of date;
 *  • Q2 is described as the **median band**, not "above average";
 *  • ranks are suppressed (with a note) when the cohort is too small (<10).
 *
 * Risk-adjusted ratios are incommensurable (Sharpe 1.2 vs a −1.35% alpha), so only
 * a normalised percentile axis makes them comparable *and* shows peer context.
 * Percentiles come from the comparison payload (same cache as the matrix), so
 * every dot is a real category rank — never a cross-category blend.
 */

const BANDS = [
  { from: 0, to: 25, bg: theme.negative.bgSoft, label: 'Q4' },
  { from: 25, to: 50, bg: theme.warning.bgSoft, label: 'Q3' },
  { from: 50, to: 75, bg: theme.accent.bgSoft, label: 'Q2' },
  { from: 75, to: 100, bg: theme.positive.bgSoft, label: 'Q1' },
]

const MIN_RANK_N = 10

const DEFAULT_METRICS = [
  { key: 'sharpe_3y', label: 'Sharpe' },
  { key: 'sortino_3y', label: 'Sortino' },
  { key: 'calmar', label: 'Calmar' },
  { key: 'alpha_3y', label: 'Alpha' },
  { key: 'information_ratio', label: 'Info ratio' },
  { key: 'rolling_consistency', label: 'Consistency' },
  { key: 'volatility_3y', label: 'Volatility' },
  { key: 'ter_percent', label: 'TER' },
]

export default function PercentileStrip({
  funds = [], peerByCode = {}, metrics = DEFAULT_METRICS, values = {}, reference,
}) {
  const nPeers = reference?.n_peers ?? null
  const ranks = reference?.ranks || {}
  const showRank = nPeers == null || nPeers >= MIN_RANK_N

  const rows = metrics
    .map((m) => {
      const dots = funds
        .map((f) => {
          const info = peerByCode[String(f.scheme_code)]?.byMetric?.[m.key]
          const pct = info?.percentile
          if (pct == null) return null
          return {
            code: f.scheme_code,
            color: f.color,
            name: f.amc_short_name || f.scheme_name,
            full: f.scheme_name,
            pct: Number(pct),
            rank: ranks?.[m.key]?.[f.scheme_code] ?? info?.category_rank ?? null,
            value: values?.[m.key]?.[f.scheme_code] ?? null,
          }
        })
        .filter(Boolean)
      return dots.length ? { ...m, dots } : null
    })
    .filter(Boolean)

  if (!rows.length) {
    return (
      <p className="text-[0.75rem] text-[#8A9CB5]">
        Peer percentiles are unavailable for this set (fewer than the minimum peers in the category, or no snapshot).
      </p>
    )
  }

  return (
    <div>
      {/* axis */}
      <div className="mb-1 flex items-center gap-3">
        <span className="w-[86px] shrink-0" />
        <div className="relative flex-1">
          <div className="flex justify-between px-0.5 text-[0.6rem] text-[#8A9CB5]">
            <span>0 · Q4</span>
            <span>25</span>
            <span>50 · median</span>
            <span>75</span>
            <span>100 · Q1</span>
          </div>
        </div>
        <span className="w-[112px] shrink-0 text-right text-[0.6rem] uppercase tracking-wide text-[#8A9CB5]">Value</span>
      </div>

      <div className="space-y-2">
        {rows.map((m) => (
          <div key={m.key} className="flex items-center gap-3">
            <span className="w-[86px] shrink-0 text-[0.7rem] font-medium text-[#94A3B8]">{m.label}</span>
            <div
              className="relative h-10 flex-1 overflow-hidden rounded"
              role="img"
              aria-label={`${m.label} percentile: ${m.dots.map((d) => `${d.name} ${d.pct.toFixed(0)}th`).join(', ')}`}
            >
              {BANDS.map((b) => (
                <div
                  key={b.label}
                  className="absolute inset-y-0"
                  style={{ left: `${b.from}%`, width: `${b.to - b.from}%`, background: b.bg }}
                  title={b.label === 'Q2' ? 'Q2 · median band' : b.label}
                />
              ))}
              {[25, 50, 75].map((t) => (
                <div key={t} className="absolute inset-y-0 w-px" style={{ left: `${t}%`, background: 'rgba(148,163,184,0.22)' }} />
              ))}
              {m.dots.map((d, i) => {
                const above = i % 2 === 0
                return (
                  <div
                    key={d.code}
                    className="absolute top-1/2 -translate-x-1/2 -translate-y-1/2"
                    // A stacking order WITHIN this strip (dot N under dot N-1), not a layer tier —
                    // which is why it is a computed expression rather than a `--z-*` token.
                    style={{ left: `${d.pct}%`, zIndex: 20 - i }}
                    title={`${d.full} · ${d.pct.toFixed(0)}th percentile${showRank && d.rank ? ` (#${d.rank} of ${nPeers})` : ''}${d.value != null ? ` · ${fmtMetric(m.key, d.value)}` : ''}`}
                  >
                    <span
                      className="block h-3 w-3 rounded-full ring-2"
                      style={{ background: d.color, '--tw-ring-color': 'rgba(11,11,11,0.85)' }}
                    />
                    <span
                      className="absolute left-1/2 -translate-x-1/2 whitespace-nowrap text-[0.6rem] font-semibold"
                      style={{ top: above ? '-0.9rem' : '0.85rem', color: d.color }}
                    >
                      {d.pct.toFixed(0)}
                    </span>
                  </div>
                )
              })}
            </div>
            <span className="flex w-[112px] shrink-0 flex-col items-end gap-0.5 text-right text-[0.6rem]">
              {m.dots.map((d) => (
                <span key={d.code} className="num" style={{ color: d.color }} title={d.full}>
                  {d.value != null ? fmtMetric(m.key, d.value) : '—'}
                </span>
              ))}
            </span>
          </div>
        ))}
      </div>

      <p className="mt-2 text-[0.65rem] text-[#8A9CB5]">
        Each dot = a fund's percentile within <strong>its own</strong> category + plan peers
        {reference?.mixed_categories
          ? ' — these funds span more than one category, so each is ranked against its own cohort (hover a dot for its n).'
          : (nPeers ? ` (n=${nPeers}${reference?.plan_type ? ` · ${reference.plan_type}` : ''})` : '')}
        {reference?.as_of ? ` · as of ${reference.as_of}` : ''}.
        Number beside the dot is the percentile; the right column is the raw value
        {showRank ? ' (rank on hover)' : ' — ranks hidden, cohort too small'}.
        Q1 = top quartile, Q2 = median band.
      </p>
    </div>
  )
}
