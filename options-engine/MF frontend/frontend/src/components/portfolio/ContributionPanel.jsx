import { Panel, EmptyState } from '../ui'
import { theme } from '../../lib/theme'
import { toNum } from '../../lib/format'

/**
 * Which holdings actually drove your return (ledger-driven attribution).
 *
 * Contribution ≈ current weight × the fund's own return. That is exact only while the
 * weights hold still, so the gap between the sum and the portfolio's own realised return is
 * reported as a **residual** — shown, never absorbed.
 */

export default function ContributionPanel({ payload, id }) {
  const rows = payload?.holdings ?? []

  if (!rows.length) {
    return (
      <Panel title="What drove your return" subtitle="Contribution by holding">
        <EmptyState
          title="No attribution available"
          reason={(payload?.disclosure ?? [])[0] || 'There is not enough NAV history over the window.'}
          hint="Contributions are computed from your own holdings, not a model."
        />
      </Panel>
    )
  }

  const maxAbs = Math.max(...rows.map((r) => Math.abs(toNum(r.contribution_pp) ?? 0)), 0.01)

  return (
    <Panel
      id={id}
      title="What drove your return"
      subtitle={`Each holding's weight × its own return, over ${payload.window_months} months`}
    >
      <div className="flex flex-col gap-2.5">
        {rows.map((r) => {
          const c = toNum(r.contribution_pp) ?? 0
          const width = (Math.abs(c) / maxAbs) * 100
          const positive = c >= 0
          return (
            <div key={r.scheme_id} className="flex items-center gap-3">
              <span className="w-56 shrink-0 truncate text-[11px]" title={r.scheme_name}
                style={{ color: theme.text.secondary }}>
                {r.scheme_name ?? `Scheme ${r.scheme_id}`}
              </span>
              <div className="h-2 flex-1 overflow-hidden rounded" style={{ background: 'rgba(255,255,255,0.06)' }}>
                <div className="h-full rounded"
                  style={{
                    width: `${Math.max(1, width).toFixed(1)}%`,
                    background: positive ? theme.positive.base : theme.negative.base,
                  }} />
              </div>
              <span className="w-16 shrink-0 text-right font-mono text-[11px] tabular-nums"
                style={{ color: positive ? theme.positive.base : theme.negative.base }}>
                {c >= 0 ? '+' : ''}{c.toFixed(2)}pp
              </span>
              <span className="hidden w-32 shrink-0 text-right font-mono text-[10px] tabular-nums sm:block"
                style={{ color: theme.text.muted }}>
                {toNum(r.weight_pct)?.toFixed(1) ?? '—'}% · {toNum(r.fund_return_pct) >= 0 ? '+' : ''}
                {toNum(r.fund_return_pct)?.toFixed(1) ?? '—'}%
              </span>
            </div>
          )
        })}
      </div>

      <div className="mt-3 flex flex-wrap items-center gap-x-6 gap-y-1 text-[11px]" style={{ color: theme.text.secondary }}>
        <span>
          Sum of contributions:{' '}
          <strong style={{ color: theme.text.primary }}>
            {toNum(payload.total_contribution_pct)?.toFixed(2) ?? '—'}pp
          </strong>
        </span>
        <span>
          Your portfolio’s own return:{' '}
          <strong style={{ color: theme.text.primary }}>
            {toNum(payload.portfolio_return_pct) == null ? '—'
              : `${toNum(payload.portfolio_return_pct).toFixed(2)}%`}
          </strong>
        </span>
        {toNum(payload.residual_pct) != null && (
          <span>
            Residual (weight drift + cash-flow timing):{' '}
            <strong style={{ color: theme.text.primary }}>
              {toNum(payload.residual_pct) >= 0 ? '+' : ''}{toNum(payload.residual_pct).toFixed(2)}pp
            </strong>
          </span>
        )}
      </div>

      {(payload.disclosure ?? []).length > 0 && (
        <p className="mt-3 text-[10px] leading-relaxed" style={{ color: theme.text.muted }}>
          {payload.disclosure[0]}
        </p>
      )}
    </Panel>
  )
}
