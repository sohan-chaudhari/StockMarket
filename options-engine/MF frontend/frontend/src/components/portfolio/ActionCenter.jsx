import { Panel, Badge, EmptyState } from '../ui'
import { theme } from '../../lib/theme'
import { formatINR, toNum } from '../../lib/format'

/**
 * The Action Center: what needs attention, what can wait, and what is fine (Workstream F/K).
 *
 * It is deliberately allowed to say **nothing needs doing**. A product that always finds a
 * problem to sell is a product that churns a portfolio.
 */

const STATUS_LABEL = {
  KEEP: 'Keep',
  MONITOR: 'Monitor',
  INVESTIGATE: 'Investigate',
  CONSIDER_REDUCING: 'Consider reducing',
  CONSIDER_REPLACING: 'Consider replacing',
  DATA_INSUFFICIENT: 'Not enough data',
}

const STATUS_VARIANT = {
  KEEP: 'green',
  MONITOR: 'amber',
  INVESTIGATE: 'amber',
  CONSIDER_REDUCING: 'amber',
  CONSIDER_REPLACING: 'red',
  DATA_INSUFFICIENT: 'default',
}

const SEVERITY_VARIANT = {
  'NO ACTION': 'green',
  MONITOR: 'blue',
  'REVIEW RECOMMENDED': 'amber',
  'REBALANCING CANDIDATE': 'amber',
  'HIGH-PRIORITY REVIEW': 'red',
}

function Row({ title, subtitle, right }) {
  return (
    <div className="flex items-start justify-between gap-3 border-t py-2.5"
      style={{ borderColor: theme.border.whiteLow }}>
      <div className="min-w-0">
        <div className="truncate text-[12px]" style={{ color: theme.text.primary }}>{title}</div>
        {subtitle && (
          <div className="mt-0.5 text-[10px] leading-snug" style={{ color: theme.text.muted }}>
            {subtitle}
          </div>
        )}
      </div>
      {right}
    </div>
  )
}

export default function ActionCenter({ diagnosis, rebalancing, health, id }) {
  const rows = diagnosis?.diagnosis ?? []
  const severity = rebalancing?.decision?.severity
  const reasons = rebalancing?.decision?.reasons ?? []
  const cashFlowFirst = rebalancing?.decision?.cash_flow_first
  const monthsToFix = rebalancing?.decision?.months_to_fix

  const actionable = rows.filter((r) => r.status === 'CONSIDER_REPLACING')
  const reducing = rows.filter((r) => r.status === 'CONSIDER_REDUCING')
  const watch = rows.filter((r) => r.status === 'MONITOR' || r.status === 'INVESTIGATE')
  const insufficient = rows.filter((r) => r.status === 'DATA_INSUFFICIENT')
  const healthy = rows.filter((r) => r.status === 'KEEP')

  // When the verdict says a change is warranted, the *reason* belongs under "Needs attention"
  // — not as a floating bullet above a column that reads "nothing requires action right now".
  const actionWarranted = ['REVIEW RECOMMENDED', 'REBALANCING CANDIDATE',
    'HIGH-PRIORITY REVIEW'].includes(severity)
  const driftNeedsAttention = actionWarranted
    ? (rebalancing?.decision?.trades ?? []).filter((t) => t.action !== 'INCREASE')
    : []

  if (!rows.length && !severity) {
    return (
      <Panel title="Action Center" subtitle="What needs attention, and what can wait">
        <EmptyState
          title="Nothing to act on yet"
          reason="Add your holdings and I will tell you what needs attention — including when the honest answer is 'nothing'."
        />
      </Panel>
    )
  }

  return (
    <Panel
      id={id}
      title="Action Center"
      subtitle="What needs attention, what can wait, and what is fine"
      action={severity ? (
        <Badge variant={SEVERITY_VARIANT[severity] ?? 'default'} size="md">{severity}</Badge>
      ) : null}
    >
      {severity === 'NO ACTION' && !actionable.length && !reducing.length && (
        <div className="mb-3 rounded-lg border px-4 py-3 text-[12px] leading-relaxed"
          style={{ color: theme.positive.light, borderColor: theme.positive.border, background: theme.positive.bgSoft }}>
          <strong style={{ color: theme.positive.base }}>No action is needed.</strong> Every
          sleeve is inside its tolerance band and no holding meets a replacement condition.
          That is a valid outcome, not a gap.
        </div>
      )}

      {reasons.length > 0 && severity !== 'NO ACTION' && (
        <ul className="mb-3 flex flex-col gap-1.5">
          {reasons.slice(0, 3).map((r, i) => (
            <li key={i} className="text-[11px] leading-snug" style={{ color: theme.text.secondary }}>
              • {r}
            </li>
          ))}
        </ul>
      )}

      {cashFlowFirst && (
        <div className="mb-3 rounded-lg border px-4 py-3 text-[11px] leading-relaxed"
          style={{ color: theme.accent.light, borderColor: theme.accent.border, background: theme.accent.bgSoft }}>
          Rather than selling anything, directing new contributions at the underweight sleeve
          closes the gap in about <strong>{monthsToFix} month{monthsToFix === 1 ? '' : 's'}</strong>{' '}
          — no exit load, no STT, no capital-gains tax.
        </div>
      )}

      <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
        <div>
          <div className="mb-1 text-[11px] font-semibold uppercase tracking-wider"
            style={{ color: theme.negative.base }}>
            Needs attention
          </div>
          {actionable.length + reducing.length === 0 && driftNeedsAttention.length === 0 ? (
            <p className="py-2 text-[11px]" style={{ color: theme.text.muted }}>
              Nothing requires action right now.
            </p>
          ) : (
            <>
              {driftNeedsAttention.map((t) => (
                <Row key={`drift-${t.key}`}
                  title={`Allocation drift — ${t.label}`}
                  subtitle={toNum(t.to_pct) != null
                    ? `${toNum(t.from_pct).toFixed(1)}% → ${toNum(t.to_pct).toFixed(1)}% · ${formatINR(t.amount_inr, 0)} to move`
                    : t.note}
                  right={<Badge variant="amber">{t.action === 'REDUCE' ? 'Reduce' : 'Rebalance'}</Badge>} />
              ))}
              {[...actionable, ...reducing].map((r) => (
                <Row key={r.scheme_id} title={r.scheme_name}
                  subtitle={(r.evidence ?? []).slice(0, 2).join(' · ') || r.what_would_change}
                  right={<Badge variant={STATUS_VARIANT[r.status]}>{STATUS_LABEL[r.status]}</Badge>} />
              ))}
            </>
          )}
        </div>

        <div>
          <div className="mb-1 text-[11px] font-semibold uppercase tracking-wider"
            style={{ color: theme.warning.base }}>
            Can wait — on watch
          </div>
          {watch.length === 0 ? (
            <p className="py-2 text-[11px]" style={{ color: theme.text.muted }}>
              Nothing is on watch.
            </p>
          ) : (
            watch.map((r) => (
              <Row key={r.scheme_id} title={r.scheme_name}
                subtitle={(r.evidence ?? []).slice(0, 2).join(' · ') || r.what_would_change}
                right={<Badge variant={STATUS_VARIANT[r.status]}>{STATUS_LABEL[r.status]}</Badge>} />
            ))
          )}
        </div>

        <div>
          <div className="mb-1 text-[11px] font-semibold uppercase tracking-wider"
            style={{ color: theme.positive.base }}>
            On track
          </div>
          {healthy.length === 0 ? (
            <p className="py-2 text-[11px]" style={{ color: theme.text.muted }}>
              No holding is fully clear yet.
            </p>
          ) : (
            healthy.map((r) => (
              <Row key={r.scheme_id} title={r.scheme_name}
                subtitle={`Weight ${toNum(r.weight_pct)?.toFixed(1) ?? '—'}%`}
                right={<Badge variant="green">Keep</Badge>} />
            ))
          )}
        </div>

        <div>
          <div className="mb-1 text-[11px] font-semibold uppercase tracking-wider"
            style={{ color: theme.text.muted }}>
            Cannot be judged
          </div>
          {insufficient.length === 0 ? (
            <p className="py-2 text-[11px]" style={{ color: theme.text.muted }}>
              Every holding has enough data to diagnose.
            </p>
          ) : (
            insufficient.map((r) => (
              <Row key={r.scheme_id} title={r.scheme_name}
                subtitle={(r.evidence ?? []).join(' · ')}
                right={<Badge variant="default">Not enough data</Badge>} />
            ))
          )}
        </div>
      </div>

      {(health?.disclosure ?? []).length > 0 && (
        <p className="mt-3 text-[10px] leading-relaxed" style={{ color: theme.text.muted }}>
          {health.disclosure[0]}
        </p>
      )}
    </Panel>
  )
}
