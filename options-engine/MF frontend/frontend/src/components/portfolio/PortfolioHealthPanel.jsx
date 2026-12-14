import { Panel, Badge, EmptyState } from '../ui'
import { HealthRing } from '../viz'
import { theme } from '../../lib/theme'
import { toNum } from '../../lib/format'

/**
 * Portfolio Health 2.0 (ADR-058) — the server-side score over the user's ACTUAL holdings.
 *
 * Two things this panel refuses to do:
 *  - show a number for a dimension with no data (it renders `n/a` and the reason), and
 *  - hide the coverage. A score built on half the inputs says so.
 */

function dimColor(score) {
  const n = toNum(score)
  if (n == null) return theme.text.muted
  if (n >= 80) return theme.positive.base
  if (n >= 65) return theme.positive.light
  if (n >= 50) return theme.warning.base
  return theme.negative.base
}

function DimensionRow({ d }) {
  const score = toNum(d.score)
  return (
    <div className="flex items-center gap-3">
      <span className="w-36 shrink-0 text-[11px]" style={{ color: theme.text.secondary }}>
        {d.label}
      </span>
      <div className="h-1.5 flex-1 overflow-hidden rounded" style={{ background: 'rgba(255,255,255,0.06)' }}>
        <div
          className="h-full rounded"
          style={{ width: score == null ? '0%' : `${score}%`, background: dimColor(score) }}
        />
      </div>
      <span className="w-14 shrink-0 text-right font-mono text-[11px] tabular-nums"
        style={{ color: dimColor(score) }}>
        {score == null ? 'n/a' : Math.round(score)}
      </span>
    </div>
  )
}

export default function PortfolioHealthPanel({ payload, id }) {
  const health = payload?.health
  if (!health) {
    return (
      <Panel title="Portfolio Health" subtitle="A 0–100 diagnostic over your actual holdings">
        <EmptyState
          title="Not enough to score yet"
          reason={(payload?.disclosure ?? [])[0] || 'Add your holdings to see a health score.'}
          hint="Every dimension needs real data — nothing here is estimated or defaulted."
        />
      </Panel>
    )
  }

  const coverage = toNum(health.coverage) ?? 0
  const unavailable = (health.dimensions ?? []).filter((d) => d.score == null)

  return (
    <Panel
      id={id}
      title="Portfolio Health"
      subtitle="Seven dimensions, computed from your own holdings — never a default"
      action={<Badge variant="purple">v{health.version}</Badge>}
    >
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-[200px_1fr]">
        <div className="flex flex-col items-center justify-center gap-2">
          <HealthRing value={health.overall_score} label="Portfolio Health" sublabel={health.grade} />
          <div className="text-center">
            <div className="text-[10px] uppercase tracking-wider" style={{ color: theme.text.muted }}>
              Data coverage
            </div>
            <div className="font-mono text-[12px]" style={{ color: coverage > 0.85 ? theme.positive.base : theme.warning.base }}>
              {(coverage * 100).toFixed(0)}%
            </div>
          </div>
        </div>

        <div className="flex flex-col gap-2.5">
          {(health.dimensions ?? []).map((d) => <DimensionRow key={d.key} d={d} />)}
          <p className="mt-1 text-[10px] leading-relaxed" style={{ color: theme.text.muted }}>
            Weighted: Suitability 20% · Performance 15% · Risk 15% · Diversification 15% ·
            Quality 15% · Cost 10% · Data confidence 10%. A dimension with no data is
            <strong style={{ color: theme.text.secondary }}> excluded</strong> and the rest are
            renormalised — it is never scored as neutral.
            {unavailable.length > 0 && ` Not scored here: ${unavailable.map((d) => d.label).join(', ')}.`}
          </p>
        </div>
      </div>

      <div className="mt-5 grid grid-cols-1 gap-4 md:grid-cols-2">
        <div>
          <div className="mb-2 text-[11px] font-semibold uppercase tracking-wider" style={{ color: theme.positive.base }}>
            What&apos;s working
          </div>
          <ul className="flex flex-col gap-1.5">
            {(health.strengths ?? []).slice(0, 5).map((t, i) => (
              <li key={i} className="flex gap-2 text-[11px] leading-snug" style={{ color: theme.text.secondary }}>
                <span style={{ color: theme.positive.base }}>+</span>{t}
              </li>
            ))}
            {!health.strengths?.length && (
              <li className="text-[11px]" style={{ color: theme.text.muted }}>No clear strengths detected.</li>
            )}
          </ul>
        </div>
        <div>
          <div className="mb-2 text-[11px] font-semibold uppercase tracking-wider" style={{ color: theme.negative.base }}>
            What&apos;s not
          </div>
          <ul className="flex flex-col gap-1.5">
            {(health.concerns ?? []).slice(0, 5).map((t, i) => (
              <li key={i} className="flex gap-2 text-[11px] leading-snug" style={{ color: theme.text.secondary }}>
                <span style={{ color: theme.negative.base }}>–</span>{t}
              </li>
            ))}
            {!health.concerns?.length && (
              <li className="text-[11px]" style={{ color: theme.text.muted }}>No material weaknesses detected.</li>
            )}
          </ul>
        </div>
      </div>
      {/* No "what to do" column here: the Action Center above is the single action surface.
          Duplicating advice in two panels is how a page starts contradicting itself. */}
      <p className="mt-3 text-[10px] leading-relaxed" style={{ color: theme.text.muted }}>
        What to do about any of this is in the <strong style={{ color: theme.text.secondary }}>Action Center</strong>.
      </p>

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
