import { Panel, Badge, Button, EmptyState } from '../ui'
import { theme } from '../../lib/theme'
import { formatINR, toNum } from '../../lib/format'

/**
 * The Rebalancing Studio — the signature surface (Workstream F).
 *
 * It shows the verdict, the reason, target vs actual per sleeve, where each sleeve should go
 * (the near band edge, not the target), the trades, the friction, and — crucially — the
 * **cash-flow-first** alternative to selling at all.
 */

const SEVERITY_VARIANT = {
  'NO ACTION': 'green',
  MONITOR: 'blue',
  'REVIEW RECOMMENDED': 'amber',
  'REBALANCING CANDIDATE': 'amber',
  'HIGH-PRIORITY REVIEW': 'red',
}

function money(v) {
  const n = toNum(v)
  return n == null ? '—' : formatINR(n, 0)
}

function DriftRow({ d }) {
  const drift = toNum(d.drift_pp) ?? 0
  const color = !d.triggered ? theme.text.secondary
    : drift > 0 ? theme.warning.base : theme.accent.light
  return (
    <tr className="border-t" style={{ borderColor: theme.border.whiteLow }}>
      <td className="px-4 py-2 text-[11px] capitalize" style={{ color: theme.text.primary }}>
        {d.label}
        {d.triggered && (
          <Badge variant="amber" className="ml-2">outside band</Badge>
        )}
      </td>
      <td className="px-3 py-2 text-right font-mono text-[11px] tabular-nums" style={{ color: theme.text.secondary }}>
        {(toNum(d.target_pct) ?? 0).toFixed(1)}%
      </td>
      <td className="px-3 py-2 text-right font-mono text-[11px] tabular-nums" style={{ color: theme.text.primary }}>
        {(toNum(d.actual_pct) ?? 0).toFixed(1)}%
      </td>
      <td className="px-3 py-2 text-right font-mono text-[11px] tabular-nums" style={{ color }}>
        {drift >= 0 ? '+' : ''}{drift.toFixed(1)}pp
      </td>
      <td className="px-3 py-2 text-right font-mono text-[11px] tabular-nums" style={{ color: theme.text.muted }}>
        {toNum(d.rel_drift_pct) == null ? '—' : `${toNum(d.rel_drift_pct).toFixed(0)}%`}
      </td>
    </tr>
  )
}

export default function RebalancingStudio({ payload, id, onAcknowledge }) {
  const decision = payload?.decision

  if (!decision) {
    return (
      <Panel title="Rebalancing Studio" subtitle="Is a change worth the friction?">
        <EmptyState
          title="No rebalancing verdict yet"
          reason={(payload?.disclosure ?? [])[0] || 'Add your holdings and a profile to see whether a rebalance is justified.'}
          hint="Targets come from your own profile — they are never invented."
        />
      </Panel>
    )
  }

  const drifts = decision.drifts ?? []
  const trades = decision.trades ?? []

  return (
    <Panel
      id={id}
      title="Rebalancing Studio"
      subtitle="Dual band: 5pp absolute or 25% of target · destination is the near band edge"
      action={(
        <div className="flex items-center gap-2">
          {payload?.acknowledged_at ? (
            <Badge variant="green">Reviewed</Badge>
          ) : onAcknowledge ? (
            <Button variant="subtle" size="sm" onClick={onAcknowledge}>Mark as reviewed</Button>
          ) : null}
          <Badge variant={SEVERITY_VARIANT[decision.severity] ?? 'default'} size="md">{decision.severity}</Badge>
        </div>
      )}
    >
      {(decision.reasons ?? []).length > 0 && (
        <ul className="mb-3 flex flex-col gap-1.5">
          {decision.reasons.map((r, i) => (
            <li key={i} className="text-[11px] leading-snug" style={{ color: theme.text.secondary }}>
              • {r}
            </li>
          ))}
        </ul>
      )}

      <div className="overflow-x-auto">
        <table className="w-full min-w-[620px] text-left">
          <thead>
            <tr className="text-[10px] uppercase tracking-wider" style={{ color: theme.text.muted }}>
              <th className="px-4 py-2 font-medium">Sleeve</th>
              <th className="px-3 py-2 text-right font-medium">Target</th>
              <th className="px-3 py-2 text-right font-medium">Actual</th>
              <th className="px-3 py-2 text-right font-medium">Drift</th>
              <th className="px-3 py-2 text-right font-medium">Relative</th>
            </tr>
          </thead>
          <tbody>
            {drifts.map((d) => <DriftRow key={d.key} d={d} />)}
          </tbody>
        </table>
      </div>

      {decision.cash_flow_first && (
        <div className="mt-4 rounded-lg border px-4 py-3"
          style={{ borderColor: theme.positive.border, background: theme.positive.bgSoft }}>
          <div className="text-[11px] font-semibold uppercase tracking-wider" style={{ color: theme.positive.base }}>
            Fix it with contributions, not sales
          </div>
          <p className="mt-1 text-[11px] leading-relaxed" style={{ color: theme.text.secondary }}>
            New SIP contributions close the gap in about{' '}
            <strong style={{ color: theme.text.primary }}>
              {decision.months_to_fix} month{decision.months_to_fix === 1 ? '' : 's'}
            </strong>
            , so no sale is proposed — that avoids exit load, STT and capital-gains tax entirely.
          </p>
          <ul className="mt-2 flex flex-col gap-1">
            {trades.map((t, i) => (
              <li key={i} className="text-[11px]" style={{ color: theme.text.secondary }}>
                → <span className="capitalize">{t.label}</span>: {money(t.amount_inr)} of new
                contributions
              </li>
            ))}
          </ul>
        </div>
      )}

      {!decision.cash_flow_first && trades.length > 0 && (
        <div className="mt-4">
          <div className="mb-2 text-[11px] font-semibold uppercase tracking-wider" style={{ color: theme.accent.light }}>
            Proposed moves
          </div>
          <div className="overflow-x-auto">
            <table className="w-full min-w-[620px] text-left">
              <thead>
                <tr className="text-[10px] uppercase tracking-wider" style={{ color: theme.text.muted }}>
                  <th className="px-4 py-2 font-medium">Sleeve</th>
                  <th className="px-3 py-2 font-medium">Action</th>
                  <th className="px-3 py-2 text-right font-medium">From → To</th>
                  <th className="px-3 py-2 text-right font-medium">Amount</th>
                  <th className="px-3 py-2 text-right font-medium">Cost</th>
                </tr>
              </thead>
              <tbody>
                {trades.map((t, i) => (
                  <tr key={i} className="border-t" style={{ borderColor: theme.border.whiteLow }}>
                    <td className="px-4 py-2 text-[11px] capitalize" style={{ color: theme.text.primary }}>{t.label}</td>
                    <td className="px-3 py-2">
                      <Badge variant={t.action === 'REDUCE' ? 'amber' : 'blue'}>{t.action}</Badge>
                    </td>
                    <td className="px-3 py-2 text-right font-mono text-[11px] tabular-nums" style={{ color: theme.text.secondary }}>
                      {(toNum(t.from_pct) ?? 0).toFixed(1)}% → {(toNum(t.to_pct) ?? 0).toFixed(1)}%
                    </td>
                    <td className="px-3 py-2 text-right font-mono text-[11px] tabular-nums" style={{ color: theme.text.primary }}>
                      {money(t.amount_inr)}
                    </td>
                    <td className="px-3 py-2 text-right font-mono text-[11px] tabular-nums"
                      style={{ color: toNum(t.estimated_cost_inr) > 0 ? theme.negative.base : theme.text.muted }}>
                      {toNum(t.estimated_cost_inr) > 0 ? money(t.estimated_cost_inr) : '—'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="mt-2 text-[11px]" style={{ color: theme.text.secondary }}>
            Total estimated friction:{' '}
            <strong style={{ color: theme.text.primary }}>{money(decision.estimated_cost_inr)}</strong>{' '}
            ({toNum(decision.estimated_cost_pct)?.toFixed(2) ?? '0.00'}% of the portfolio).
          </p>
        </div>
      )}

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
