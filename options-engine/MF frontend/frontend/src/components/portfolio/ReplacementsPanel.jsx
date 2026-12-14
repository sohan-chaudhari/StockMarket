import { Panel, Badge, EmptyState } from '../ui'
import { theme } from '../../lib/theme'
import { toNum } from '../../lib/format'

/**
 * Alternatives for holdings under review.
 *
 * This is the "buy" half of the decision: the diagnosis says a fund should be reviewed, and
 * this says **with what**. Candidates come from the certified engine, are same-category only
 * (matched on the canonical peer-group key, not the raw SEBI string), and the winner is not the
 * highest return — it is the best blend of certified quality, investor fit and risk-adjusted
 * behaviour, with an overlap penalty.
 *
 * The panel is allowed to say **nothing should change**: a marginal improvement does not justify
 * the exit load and the tax.
 */

const VERDICT_VARIANT = { RECOMMEND_REPLACEMENT: 'amber', NO_REPLACEMENT_JUSTIFIED: 'green' }
const VERDICT_LABEL = {
  RECOMMEND_REPLACEMENT: 'An alternative is worth reviewing',
  NO_REPLACEMENT_JUSTIFIED: 'No alternative is worth the switch',
}

function Dim({ label, items, color, sign }) {
  if (!items?.length) return null
  return (
    <div>
      <div className="text-[10px] font-semibold uppercase tracking-wider" style={{ color }}>{label}</div>
      <ul className="mt-1 flex flex-col gap-0.5">
        {items.slice(0, 4).map((t, i) => (
          <li key={i} className="text-[11px]" style={{ color: theme.text.secondary }}>
            <span style={{ color }}>{sign}</span> {t}
          </li>
        ))}
      </ul>
    </div>
  )
}

export default function ReplacementsPanel({ payload, id }) {
  const assessments = payload?.assessments ?? []

  if (!assessments.length) {
    return (
      <Panel id={id} title="Alternatives" subtitle="What to replace a fund with, if anything">
        <EmptyState
          title="Nothing is under review"
          reason={(payload?.disclosure ?? [])[0]
            || 'A fund is only shopped around when the diagnosis puts it under review.'}
          hint="Nothing is compared merely because it had a weak quarter."
        />
      </Panel>
    )
  }

  return (
    <Panel id={id} title="Alternatives"
      subtitle="Same category only · the best candidate is not the highest return">
      <div className="flex flex-col gap-5">
        {assessments.map((a) => (
          <div key={a.incumbent_scheme_id} className="flex flex-col gap-3 rounded-lg border p-4"
            style={{ borderColor: theme.border.whiteLow, background: 'rgba(255,255,255,0.015)' }}>
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="min-w-0">
                <div className="text-[12px] font-medium" style={{ color: theme.text.primary }}>
                  {a.incumbent_name}
                </div>
                <div className="mt-0.5 text-[10px]" style={{ color: theme.text.muted }}>
                  {a.incumbent_category} · {a.n_eligible} same-category candidate
                  {a.n_eligible === 1 ? '' : 's'} compared
                </div>
              </div>
              <div className="flex items-center gap-2">
                <Badge variant="amber">{String(a.status ?? '').replace(/_/g, ' ').toLowerCase()}</Badge>
                <Badge variant={VERDICT_VARIANT[a.verdict] ?? 'default'}>
                  {VERDICT_LABEL[a.verdict] ?? a.verdict}
                </Badge>
              </div>
            </div>

            {a.best && (
              <>
                <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
                  <span className="text-[13px] font-semibold" style={{ color: theme.text.primary }}>
                    {a.best.scheme_name}
                  </span>
                  <Badge variant="green">{a.best.tier}</Badge>
                  <span className="font-mono text-[11px] tabular-nums" style={{ color: theme.positive.base }}>
                    +{toNum(a.best.score_gap)?.toFixed(1)} points vs your fund
                  </span>
                  {toNum(a.best.overlap_pct) != null && (
                    <span className="text-[10px]" style={{ color: theme.text.muted }}>
                      {toNum(a.best.overlap_pct).toFixed(0)}% overlap with the rest of the book
                    </span>
                  )}
                </div>
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <Dim label="What improves" items={a.best.improves}
                    color={theme.positive.base} sign="+" />
                  <Dim label="What gets worse" items={a.best.deteriorates}
                    color={theme.negative.base} sign="–" />
                </div>
              </>
            )}

            {(a.ranked ?? []).length > 1 && (
              <div className="overflow-x-auto">
                <table className="w-full min-w-[520px] text-left">
                  <thead>
                    <tr className="text-[10px] uppercase tracking-wider" style={{ color: theme.text.muted }}>
                      <th className="py-1.5 pr-3 font-medium">Other candidates</th>
                      <th className="py-1.5 px-3 font-medium">Tier</th>
                      <th className="py-1.5 px-3 text-right font-medium">Score</th>
                      <th className="py-1.5 px-3 text-right font-medium">Gap</th>
                      <th className="py-1.5 pl-3 text-right font-medium">Overlap</th>
                    </tr>
                  </thead>
                  <tbody>
                    {a.ranked.slice(1, 4).map((r) => (
                      <tr key={r.scheme_id} className="border-t" style={{ borderColor: theme.border.whiteLow }}>
                        <td className="max-w-[260px] truncate py-1.5 pr-3 text-[11px]" style={{ color: theme.text.secondary }}>
                          {r.scheme_name}
                        </td>
                        <td className="py-1.5 px-3 text-[11px]" style={{ color: theme.text.secondary }}>{r.tier}</td>
                        <td className="py-1.5 px-3 text-right font-mono text-[11px] tabular-nums" style={{ color: theme.text.secondary }}>
                          {toNum(r.score)?.toFixed(1)}
                        </td>
                        <td className="py-1.5 px-3 text-right font-mono text-[11px] tabular-nums" style={{ color: theme.text.secondary }}>
                          +{toNum(r.score_gap)?.toFixed(1)}
                        </td>
                        <td className="py-1.5 pl-3 text-right font-mono text-[11px] tabular-nums" style={{ color: theme.text.muted }}>
                          {toNum(r.overlap_pct) == null ? '—' : `${toNum(r.overlap_pct).toFixed(0)}%`}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            <ul className="flex flex-col gap-1">
              {(a.reasons ?? []).map((r, i) => (
                <li key={i} className="text-[11px] leading-snug" style={{ color: theme.text.secondary }}>
                  • {r}
                </li>
              ))}
            </ul>
          </div>
        ))}
      </div>

      {(payload.disclosure ?? []).length > 0 && (
        <ul className="mt-4 flex flex-col gap-1.5">
          {payload.disclosure.map((d, i) => (
            <li key={i} className="rounded-md border px-3 py-2 text-[10px] leading-relaxed"
              style={{ color: theme.text.muted, borderColor: theme.border.whiteLow, background: 'rgba(255,255,255,0.015)' }}>
              {d}
            </li>
          ))}
        </ul>
      )}
    </Panel>
  )
}
