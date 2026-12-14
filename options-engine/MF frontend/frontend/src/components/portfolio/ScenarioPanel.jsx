import { Panel, Badge, EmptyState } from '../ui'
import { theme } from '../../lib/theme'
import { toNum } from '../../lib/format'

/**
 * The whole-portfolio proposal (ADR-061), compared with what the user actually holds.
 *
 * The honest outcome is often **"no change is justified"** — a sample covariance always
 * yields *some* tiny improvement, so a noise floor decides whether the friction is worth it.
 */

const VERDICT_VARIANT = {
  PROPOSE_CHANGE: 'amber',
  NO_CHANGE_JUSTIFIED: 'green',
  REJECTED: 'red',
}

const VERDICT_LABEL = {
  PROPOSE_CHANGE: 'A change is worth considering',
  NO_CHANGE_JUSTIFIED: 'No change is justified',
  REJECTED: 'Rejected — a constraint is violated',
}

const METHOD_LABEL = {
  min_variance_ledoit_wolf: 'Minimum variance · Ledoit–Wolf covariance',
  min_variance: 'Minimum variance',
  hrp: 'Hierarchical risk parity',
  equal_weight: 'Equal weight',
  risk_parity: 'Risk parity',
}

function Stat({ label, current, proposed, delta, suffix = '%' }) {
  const c = toNum(current)
  const p = toNum(proposed)
  const d = toNum(delta)
  const improving = d != null && d < 0
  return (
    <div className="rounded-lg border px-3 py-2.5" style={{ borderColor: theme.border.whiteLow }}>
      <div className="text-[10px] uppercase tracking-wider" style={{ color: theme.text.muted }}>{label}</div>
      <div className="mt-1 flex items-baseline gap-2">
        <span className="font-mono text-[12px] tabular-nums" style={{ color: theme.text.secondary }}>
          {c == null ? '—' : `${c.toFixed(2)}${suffix}`}
        </span>
        <span style={{ color: theme.text.muted }}>→</span>
        <span className="font-mono text-[13px] font-semibold tabular-nums" style={{ color: theme.text.primary }}>
          {p == null ? '—' : `${p.toFixed(2)}${suffix}`}
        </span>
      </div>
      {d != null && (
        <div className="mt-0.5 text-[10px] font-mono tabular-nums"
          style={{ color: improving ? theme.positive.base : theme.negative.base }}>
          {d >= 0 ? '+' : ''}{d.toFixed(2)}{suffix === '%' ? 'pp' : ''}
        </div>
      )}
    </div>
  )
}

export default function ScenarioPanel({ payload, id }) {
  const s = payload?.scenario
  if (!s) {
    return (
      <Panel title="Portfolio scenario" subtitle="Is a whole-portfolio change worth the friction?">
        <EmptyState
          title="No proposal available"
          reason={(payload?.disclosure ?? [])[0] || 'There is not enough common history to estimate a covariance.'}
          hint="Expected returns are never estimated — this is a risk-shaping layer, not a forecast."
        />
      </Panel>
    )
  }

  return (
    <Panel
      id={id}
      title="Portfolio scenario"
      subtitle={METHOD_LABEL[s.method] ?? s.method.replace(/_/g, ' ')}
      action={<Badge variant={VERDICT_VARIANT[s.verdict] ?? 'default'} size="md">{VERDICT_LABEL[s.verdict] ?? s.verdict}</Badge>}
    >
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
        <Stat label="Volatility" current={s.current?.volatility_pct} proposed={s.proposed?.volatility_pct}
          delta={s.delta?.volatility_pp} />
        <Stat label="Effective N" current={s.current?.effective_n} proposed={s.proposed?.effective_n}
          delta={s.delta?.effective_n_change} suffix="" />
        <Stat label="Largest holding" current={s.current?.max_weight_pct} proposed={s.proposed?.max_weight_pct}
          delta={s.delta?.max_weight_pp} />
        <Stat label="Diversification ratio" current={s.current?.diversification_ratio}
          proposed={s.proposed?.diversification_ratio} suffix="" />
        <div className="rounded-lg border px-3 py-2.5" style={{ borderColor: theme.border.whiteLow }}>
          <div className="text-[10px] uppercase tracking-wider" style={{ color: theme.text.muted }}>
            Funds
          </div>
          <div className="mt-1 font-mono text-[13px] tabular-nums" style={{ color: theme.text.primary }}>
            {s.current?.n_funds ?? '—'} → {s.proposed?.n_funds ?? '—'}
          </div>
        </div>
      </div>

      <div className="mt-4">
        <div className="mb-2 text-[11px] font-semibold uppercase tracking-wider" style={{ color: theme.accent.light }}>
          Methods compared
        </div>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[520px] text-left">
            <thead>
              <tr className="text-[10px] uppercase tracking-wider" style={{ color: theme.text.muted }}>
                <th className="px-3 py-2 font-medium">Method</th>
                <th className="px-3 py-2 text-right font-medium">Volatility</th>
                <th className="px-3 py-2 text-right font-medium">Effective N</th>
                <th className="px-3 py-2 text-right font-medium">Largest</th>
              </tr>
            </thead>
            <tbody>
              <tr className="border-t" style={{ borderColor: theme.border.whiteLow }}>
                <td className="px-3 py-2 text-[11px]" style={{ color: theme.text.primary }}>
                  Your current book
                </td>
                <td className="px-3 py-2 text-right font-mono text-[11px] tabular-nums" style={{ color: theme.text.secondary }}>
                  {toNum(s.current?.volatility_pct)?.toFixed(2) ?? '—'}%
                </td>
                <td className="px-3 py-2 text-right font-mono text-[11px] tabular-nums" style={{ color: theme.text.secondary }}>
                  {toNum(s.current?.effective_n)?.toFixed(2) ?? '—'}
                </td>
                <td className="px-3 py-2 text-right font-mono text-[11px] tabular-nums" style={{ color: theme.text.secondary }}>
                  {toNum(s.current?.max_weight_pct)?.toFixed(1) ?? '—'}%
                </td>
              </tr>
              {Object.entries(s.comparators ?? {}).map(([key, v]) => (
                <tr key={key} className="border-t" style={{ borderColor: theme.border.whiteLow }}>
                  <td className="px-3 py-2 text-[11px] capitalize" style={{ color: theme.text.primary }}>
                    {METHOD_LABEL[key] ?? key.replace(/_/g, ' ')}
                    {key === 'min_variance' && <Badge variant="blue" className="ml-2">default</Badge>}
                  </td>
                  <td className="px-3 py-2 text-right font-mono text-[11px] tabular-nums" style={{ color: theme.text.secondary }}>
                    {toNum(v.volatility_pct)?.toFixed(2) ?? '—'}%
                  </td>
                  <td className="px-3 py-2 text-right font-mono text-[11px] tabular-nums" style={{ color: theme.text.secondary }}>
                    {toNum(v.effective_n)?.toFixed(2) ?? '—'}
                  </td>
                  <td className="px-3 py-2 text-right font-mono text-[11px] tabular-nums" style={{ color: theme.text.secondary }}>
                    {toNum(v.max_weight_pct)?.toFixed(1) ?? '—'}%
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {(s.violations ?? []).length > 0 && (
        <ul className="mt-3 flex flex-col gap-1">
          {s.violations.map((v, i) => (
            <li key={i} className="text-[11px]" style={{ color: theme.negative.base }}>• {v}</li>
          ))}
        </ul>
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
