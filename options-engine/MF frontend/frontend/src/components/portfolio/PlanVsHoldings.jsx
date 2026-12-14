import { Panel, Badge, EmptyState } from '../ui'
import { theme } from '../../lib/theme'
import { formatINR, toNum } from '../../lib/format'

/**
 * D1 — the recommended plan vs what you actually hold.
 *
 * This is deliberately a **weights** comparison. It does not price the switch: exit load, STT
 * and capital-gains tax need the holding periods and cost basis, which live in the
 * Rebalancing Studio. Saying so is part of the panel, not a footnote.
 */

const ACTION_VARIANT = {
  ALIGNED: 'green',
  UNDER: 'blue',
  OVER: 'amber',
  NOT_HELD: 'purple',
  NOT_IN_PLAN: 'default',
}

const ACTION_LABEL = {
  ALIGNED: 'Aligned',
  UNDER: 'Under',
  OVER: 'Over',
  NOT_HELD: 'Not held',
  NOT_IN_PLAN: 'Not in plan',
}

function pct(v, d = 1) {
  return toNum(v) == null ? '—' : `${toNum(v).toFixed(d)}%`
}

export default function PlanVsHoldings({ payload }) {
  if (!payload) return null

  if (!payload.plan) {
    return (
      <Panel id="vs-plan" title="Plan vs your holdings" subtitle="What the engine suggests, next to what you own">
        <EmptyState
          title="Nothing to compare yet"
          reason={(payload.disclosure ?? [])[0] || 'Generate a recommendation first.'}
          hint="Once you have both a plan and a ledger, the gap between them shows up here."
        />
      </Panel>
    )
  }

  const rows = payload.rows ?? []
  const sleeves = payload.sleeves ?? []
  const summary = payload.summary ?? {}

  return (
    <Panel
      id="vs-plan"
      title="Plan vs your holdings"
      subtitle={`Plan from session #${payload.plan.session_id} · ${payload.plan.n_funds} funds`}
      action={(
        <Badge variant={summary.alignment_pct >= 80 ? 'green' : summary.alignment_pct >= 50 ? 'amber' : 'red'} size="md">
          {summary.alignment_pct}% aligned
        </Badge>
      )}
    >
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-5">
        {[
          { label: 'Aligned', value: summary.n_aligned, variant: 'green' },
          { label: 'Under', value: summary.n_under, variant: 'blue' },
          { label: 'Over', value: summary.n_over, variant: 'amber' },
          { label: 'Not held', value: summary.n_not_held, variant: 'purple' },
          { label: 'Not in plan', value: summary.n_not_in_plan, variant: 'default' },
        ].map((c) => (
          <div key={c.label} className="rounded-lg border px-3 py-2.5" style={{ borderColor: theme.border.whiteLow }}>
            <div className="text-[10px] uppercase tracking-wider" style={{ color: theme.text.muted }}>{c.label}</div>
            <div className="mt-1 font-mono text-[15px] font-semibold tabular-nums" style={{ color: theme.text.primary }}>
              {c.value ?? '—'}
            </div>
          </div>
        ))}
      </div>

      <div className="mt-4 overflow-x-auto">
        <table className="w-full min-w-[720px] text-left">
          <thead>
            <tr className="text-[10px] uppercase tracking-wider" style={{ color: theme.text.muted }}>
              <th className="px-3 py-2 font-medium">Fund</th>
              <th className="px-3 py-2 text-right font-medium">Plan</th>
              <th className="px-3 py-2 text-right font-medium">You hold</th>
              <th className="px-3 py-2 text-right font-medium">Gap</th>
              <th className="px-3 py-2 text-right font-medium">In rupees</th>
              <th className="px-3 py-2 text-right font-medium">Status</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => {
              const d = toNum(r.delta_pp)
              const deltaColor = d == null ? theme.text.muted : d > 0 ? theme.warning.base : theme.accent.light
              return (
                <tr key={r.scheme_id} className="border-t" style={{ borderColor: theme.border.whiteLow }}>
                  <td className="px-3 py-2">
                    <span className="block max-w-[240px] truncate text-[11px]" style={{ color: theme.text.primary }}>
                      {r.scheme_name ?? `Scheme ${r.scheme_id}`}
                    </span>
                    <span className="text-[10px]" style={{ color: theme.text.muted }}>{r.scheme_category ?? '—'}</span>
                  </td>
                  <td className="px-3 py-2 text-right font-mono text-[11px] tabular-nums" style={{ color: theme.text.secondary }}>
                    {pct(r.plan_weight_pct)}
                  </td>
                  <td className="px-3 py-2 text-right font-mono text-[11px] tabular-nums" style={{ color: theme.text.secondary }}>
                    {pct(r.actual_weight_pct)}
                  </td>
                  <td className="px-3 py-2 text-right font-mono text-[11px] tabular-nums" style={{ color: deltaColor }}>
                    {d == null ? '—' : `${d >= 0 ? '+' : ''}${d.toFixed(1)}pp`}
                  </td>
                  <td className="px-3 py-2 text-right font-mono text-[11px] tabular-nums" style={{ color: theme.text.secondary }}>
                    {toNum(r.value_delta) == null ? '—' : formatINR(r.value_delta, 0)}
                  </td>
                  <td className="px-3 py-2 text-right">
                    <Badge variant={ACTION_VARIANT[r.action] ?? 'default'}>{ACTION_LABEL[r.action] ?? r.action}</Badge>
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>

      {sleeves.length > 0 && (
        <div className="mt-4">
          <div className="mb-2 text-[11px] font-semibold uppercase tracking-wider" style={{ color: theme.accent.light }}>
            By sleeve
          </div>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            {sleeves.map((s) => (
              <div key={s.sleeve} className="rounded-lg border px-3 py-2.5" style={{ borderColor: theme.border.whiteLow }}>
                <div className="text-[10px] uppercase tracking-wider capitalize" style={{ color: theme.text.muted }}>{s.sleeve}</div>
                <div className="mt-1 font-mono text-[12px] tabular-nums" style={{ color: theme.text.primary }}>
                  {s.actual_pct.toFixed(1)}% <span style={{ color: theme.text.muted }}>/ {s.plan_pct.toFixed(1)}%</span>
                </div>
                <div className="text-[10px] font-mono tabular-nums"
                  style={{ color: s.drift_pp > 0 ? theme.warning.base : theme.accent.light }}>
                  {s.drift_pp >= 0 ? '+' : ''}{s.drift_pp.toFixed(1)}pp
                </div>
              </div>
            ))}
          </div>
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
