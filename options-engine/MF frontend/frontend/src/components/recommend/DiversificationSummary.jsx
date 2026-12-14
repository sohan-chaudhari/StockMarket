import { Badge } from '../ui'
import { theme } from '../../lib/theme'

/**
 * A retail-readable diversification summary for the hero.
 *
 * It uses the backend's existing PRS categories and holdings-coverage block. It
 * does not create a new score or threshold. The detailed correlation matrix and
 * the full audit trail remain available below.
 */

const pct = (v, d = 1) => (v == null ? '—' : `${(Number(v) * 100).toFixed(d)}%`)
const num = (v, d = 1) => (v == null ? '—' : Number(v).toFixed(d))

const CATEGORY_VARIANT = {
  'Low redundancy': 'green',
  'Some similarity': 'blue',
  'High similarity': 'amber',
  'Elevated similarity': 'amber',
  'Very high redundancy': 'red',
}

function Tile({ label, value, hint }) {
  return (
    <div className="rounded-lg border px-3 py-2" style={{ borderColor: 'rgba(148,163,184,0.10)', background: 'rgba(255,255,255,0.015)' }}>
      <div className="label-xs">{label}</div>
      <div className="val-md mt-0.5 tabular-nums" style={{ color: theme.text.primary }}>{value}</div>
      {hint ? <div className="mt-0.5 text-[0.65rem]" style={{ color: theme.text.muted }}>{hint}</div> : null}
    </div>
  )
}

export default function DiversificationSummary({ allocation, funds = [] }) {
  const cap = allocation?.cap_mix_final || allocation?.cap_mix
  const div = allocation?.diversification || {}
  const prs = div.redundancy
  const coverage = div.holdings_coverage
  const measured = div.measured
  const worst = prs?.worst_pair
  const category = worst?.category
  const hasPrs = Boolean(prs && prs.status === 'ok' && prs.n_scored > 0)
  const capRows = ['defensive', 'mid', 'small'].map((k) => [k, Number(cap?.realised?.[k] || 0)])
  const capTotal = capRows.reduce((s, [, v]) => s + v, 0)

  return (
    <section className="rounded-xl border p-4" style={{ borderColor: 'rgba(148,163,184,0.12)' }} aria-label="Portfolio diversification summary">
      <div className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
        <div>
          <div className="text-[0.85rem] font-semibold" style={{ color: theme.text.primary }}>Diversification at a glance</div>
          <div className="text-[0.7rem]" style={{ color: theme.text.muted }}>
            Different exposures, measured — not inferred from category labels.
          </div>
        </div>
        <Badge size="sm" variant="default">{funds.length} funds · {prs?.n_pairs ?? 0} pairs</Badge>
      </div>

      <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
        <Tile
          label="Observed redundancy"
          value={hasPrs ? (category || 'Scored') : 'Not measured'}
          hint={hasPrs ? `mean PRS ${num(prs.mean_score)} · worst ${num(worst?.score)}` : 'no overlapping return history'}
        />
        <Tile
          label="Holdings checkable"
          value={coverage ? `${coverage.checkable_for_overlap ?? 0} of ${coverage.n_funds ?? funds.length}` : '—'}
          hint="disclosure ≥ 50%"
        />
        <Tile
          label="Effective bets"
          value={measured?.effective_bets != null ? num(measured.effective_bets) : '—'}
          hint="risk-based, not fund count"
        />
      </div>

      <div className="mt-4 grid grid-cols-1 gap-4 lg:grid-cols-2">
        <div>
          <div className="label-xs mb-1.5">Equity cap mix</div>
          {cap?.not_applicable ? (
            <p className="text-[0.7rem]" style={{ color: theme.text.muted }}>
              Not applicable — the equity sleeve is hybrid-based or has one pure-equity fund.
            </p>
          ) : capTotal > 0 ? (
            <>
              <div className="flex h-5 overflow-hidden rounded" role="img" aria-label="Equity cap mix: defensive, mid and small">
                {capRows.map(([k, v]) => (
                  v > 0 ? <span key={k} style={{ width: `${v * 100}%`, background: k === 'defensive' ? '#4A7FB3' : k === 'mid' ? '#5CD68A' : '#C9B473' }} /> : null
                ))}
              </div>
              <div className="mt-1.5 flex flex-wrap gap-3 text-[0.65rem]" style={{ color: theme.text.secondary }}>
                {capRows.map(([k, v]) => (
                  <span key={k} className="inline-flex items-center gap-1">
                    <span className="inline-block h-2 w-2 rounded-sm" style={{ background: k === 'defensive' ? '#4A7FB3' : k === 'mid' ? '#5CD68A' : '#C9B473' }} />
                    {k} {pct(v)}
                  </span>
                ))}
                <span style={{ color: theme.text.muted }}>
                  largest {pct(cap.max_weight_of_equity ?? cap.max_weight)} of equity
                </span>
              </div>
            </>
          ) : (
            <p className="text-[0.7rem]" style={{ color: theme.text.muted }}>Cap mix unavailable for this session.</p>
          )}
        </div>

        <div>
          <div className="label-xs mb-1.5">What the evidence supports</div>
          {hasPrs ? (
            <p className="text-[0.7rem] leading-relaxed" style={{ color: theme.text.secondary }}>
              {worst ? (
                <>
                  The most similar pair is <strong style={{ color: theme.text.primary }}>{worst.a_name || worst.a}</strong> and{' '}
                  <strong style={{ color: theme.text.primary }}>{worst.b_name || worst.b}</strong> at PRS {num(worst.score)}
                  {category ? <> — <span style={{ color: CATEGORY_VARIANT[category] === 'red' ? theme.negative.base : '#C9B473' }}>{category.toLowerCase()}</span></> : null}.
                </>
              ) : 'No pair met the PRS evidence threshold.'}
              {' '}PRS is a coverage-aware redundancy measure, not a probability that two funds hold the same securities.
              {coverage && (coverage.checkable_for_overlap ?? 0) < (coverage.n_funds ?? funds.length)
                ? ' Holdings coverage is incomplete, so a low score is not a holdings-level clearance.' : ''}
            </p>
          ) : (
            <p className="text-[0.7rem] leading-relaxed" style={{ color: theme.text.secondary }}>
              Redundancy was not measured because the selected funds do not share enough return history.
              This is not evidence of zero overlap.
            </p>
          )}
          {div.sector_coverage ? (
            <p className="mt-1 text-[0.65rem]" style={{ color: theme.text.muted }}>
              Sector coverage: {div.sector_coverage}.
            </p>
          ) : (
            <p className="mt-1 text-[0.65rem]" style={{ color: theme.text.muted }}>
              Sector breadth is not included in this recommendation snapshot; no sector-diversification
              claim is made.
            </p>
          )}
        </div>
      </div>
    </section>
  )
}
