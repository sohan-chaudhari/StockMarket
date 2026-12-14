import { Badge, Panel } from '../ui'
import { theme } from '../../lib/theme'

/**
 * The engine's risk/diversification audit trail, made visible.
 *
 * The recommendation service already attaches cap-mix, PRS, holdings coverage,
 * validation, health and consistency to every book. Before this panel they were
 * only in the payload — the page showed less than the model knew. This renders the
 * **final-stage** cap mix and keeps holdings overlap, returns similarity and
 * unmeasured data explicitly separate.
 */

const pct = (v, d = 1) => (v == null ? '—' : `${(Number(v) * 100).toFixed(d)}%`)
const score = (v, d = 1) => (v == null ? '—' : Number(v).toFixed(d))

function Row({ label, value, hint }) {
  return (
    <div className="flex items-baseline justify-between gap-4 border-b border-[rgba(148,163,184,0.07)] py-1.5">
      <span className="text-[0.7rem]" style={{ color: theme.text.muted }}>{label}</span>
      <span className="text-right text-[0.75rem]" style={{ color: theme.text.primary }}>
        {value}
        {hint ? <span className="ml-1 text-[0.65rem]" style={{ color: theme.text.muted }}>{hint}</span> : null}
      </span>
    </div>
  )
}

function Missing({ what }) {
  return (
    <p className="text-[0.75rem] leading-relaxed" style={{ color: theme.text.muted }}>
      {what} unavailable for this session — regenerate the plan to attach it. This is
      not a zero.
    </p>
  )
}

export default function RiskDisclosurePanel({ allocation }) {
  const cap = allocation?.cap_mix_final || allocation?.cap_mix
  const div = allocation?.diversification || {}
  const redundancy = div.redundancy
  const coverage = div.holdings_coverage
  const validation = allocation?.validation
  const health = allocation?.health
  const consistency = allocation?.consistency
  const notes = div.guardrail_notes || []

  return (
    <Panel
      title="Risk & diversification controls"
      subtitle="What the engine measured, what it enforced, and what it could not see"
      action={<Badge size="sm" variant="default">engine audit trail</Badge>}
      className="animate-fade-in"
    >
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
        <div>
          <div className="label-xs mb-2">Cap mix · {cap?.stage === 'final' ? 'final weights' : 'pre-construction'}</div>
          {cap && !cap.not_applicable ? (
            <>
              <Row label="Pure-equity share" value={pct(cap.pure_equity_share)} />
              <Row label="Largest fund of equity" value={pct(cap.max_weight_of_equity ?? cap.max_weight)} />
              <Row label="Largest fund of portfolio" value={pct(cap.max_weight_of_portfolio)} />
              <Row
                label="40% of equity cap"
                value={cap.cap_satisfied ? 'held' : 'not held'}
                hint={`${cap.pure_n || 0} pure-equity funds`}
              />
              <div className="mt-2 flex flex-wrap gap-2">
                {Object.entries(cap.realised || {}).map(([k, v]) => (
                  <span key={k} className="rounded border px-2 py-0.5 text-[0.65rem]"
                    style={{ borderColor: 'rgba(148,163,184,0.12)', color: theme.text.secondary }}>
                    {k} {pct(v, 0)}
                  </span>
                ))}
              </div>
              <p className="mt-2 text-[0.7rem] leading-relaxed" style={{ color: theme.text.muted }}>
                The cap is <strong>40% of the pure-equity sleeve</strong>, not 40% of the total portfolio.
                This summary is computed from the shipped weights; the pre-construction mix is kept in the
                payload for audit only.
              </p>
            </>
          ) : (
            <Missing what="Cap mix" />
          )}
        </div>

        <div>
          <div className="label-xs mb-2">Redundancy · PRS</div>
          {redundancy?.status === 'ok' ? (
            <>
              <Row label="Mean pairwise score" value={score(redundancy.mean_score)} hint="/ 100" />
              <Row label="Pairs scored" value={`${redundancy.n_scored || 0} of ${redundancy.n_pairs || 0}`} />
              <Row
                label="Worst pair"
                value={redundancy.worst_pair
                  ? `${redundancy.worst_pair.a_name || redundancy.worst_pair.a} ~ ${redundancy.worst_pair.b_name || redundancy.worst_pair.b}`
                  : '—'}
                hint={redundancy.worst_pair ? score(redundancy.worst_pair.score) : ''}
              />
              <p className="mt-2 text-[0.7rem] leading-relaxed" style={{ color: theme.text.muted }}>
                PRS is a coverage-aware redundancy score, not a probability and not proof of identical
                holdings. Holdings overlap, exposure similarity and NAV co-movement are reported separately
                in the payload; only the holdings signal can convict a duplicate.
              </p>
            </>
          ) : (
            <Missing what="PRS" />
          )}

          <div className="mt-4 label-xs mb-2">Holdings coverage</div>
          {coverage ? (
            <Row
              label="Checkable for overlap"
              value={`${coverage.checkable_for_overlap ?? 0} of ${coverage.n_funds ?? 0}`}
              hint="coverage ≥ 50%"
            />
          ) : (
            <Missing what="Holdings coverage" />
          )}
        </div>
      </div>

      <div className="mt-5 grid grid-cols-1 gap-4 border-t border-[rgba(148,163,184,0.08)] pt-4 sm:grid-cols-3">
        <div>
          <div className="label-xs mb-1">Validation</div>
          <div className="text-[0.8rem]" style={{ color: validation?.ok === false ? theme.negative.base : theme.text.primary }}>
            {validation ? (validation.ok ? 'Passed' : `${validation.violations?.length || 0} violation(s)`) : '—'}
          </div>
        </div>
        <div>
          <div className="label-xs mb-1">Health</div>
          <div className="text-[0.8rem]" style={{ color: theme.text.primary }}>
            {health ? `${health.overall ?? '—'} · ${health.grade || ''}` : '—'}
          </div>
        </div>
        <div>
          <div className="label-xs mb-1">Internal consistency</div>
          <div className="text-[0.8rem]" style={{ color: consistency?.ok === false ? theme.negative.base : theme.text.primary }}>
            {consistency ? (consistency.ok ? 'Passed' : `${consistency.violations?.length || 0} issue(s)`) : '—'}
          </div>
        </div>
      </div>

      {notes.length > 0 && (
        <div className="mt-4 border-t border-[rgba(148,163,184,0.08)] pt-3">
          <div className="label-xs mb-1">What the guardrails changed</div>
          <ul className="space-y-1">
            {notes.map((n) => (
              <li key={n} className="text-[0.7rem] leading-relaxed" style={{ color: '#C9B473' }}>• {n}</li>
            ))}
          </ul>
        </div>
      )}
    </Panel>
  )
}
