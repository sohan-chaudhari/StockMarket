import { Panel, Badge, Button, EmptyState } from '../ui'
import { theme } from '../../lib/theme'
import { formatCompact, clamp, toNum } from '../../lib/format'

const START_DEG = 135
const SWEEP_DEG = 270

function polar(cx, cy, r, deg) {
  const a = ((deg - 90) * Math.PI) / 180
  return { x: cx + r * Math.cos(a), y: cy + r * Math.sin(a) }
}

function arcPath(cx, cy, r, start, end) {
  const s = polar(cx, cy, r, start)
  const e = polar(cx, cy, r, end)
  const large = end - start > 180 ? 1 : 0
  return `M ${s.x} ${s.y} A ${r} ${r} 0 ${large} 1 ${e.x} ${e.y}`
}

function fmtDate(value) {
  if (!value) return null
  const d = new Date(value)
  if (Number.isNaN(d.getTime())) return null
  return d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' })
}

/**
 * Goal progress ring. `progress` is funded corpus / target (0–1) or null when
 * no target is known — a null renders an honest empty gauge, never a fabricated %.
 */
function ProgressRing({ progress, color, size = 196, stroke = 15 }) {
  const has = progress != null && Number.isFinite(progress)
  const frac = has ? clamp(progress, 0, 1) : 0
  const cx = size / 2
  const cy = size / 2
  const r = (size - stroke) / 2
  const end = START_DEG + SWEEP_DEG * frac

  return (
    <svg
      width={size}
      height={size}
      viewBox={`0 0 ${size} ${size}`}
      className="block shrink-0"
      role="img"
      aria-label={has ? `${Math.round(frac * 100)} percent of goal funded` : 'Goal progress unavailable'}
    >
      <defs>
        <linearGradient id="goalRingGrad" x1="0%" y1="0%" x2="100%" y2="100%">
          <stop offset="0%" stopColor={theme.accent.base} />
          <stop offset="100%" stopColor={theme.positive.base} />
        </linearGradient>
      </defs>
      <path d={arcPath(cx, cy, r, START_DEG, START_DEG + SWEEP_DEG)} fill="none" stroke={theme.border.whiteLow} strokeWidth={stroke} strokeLinecap="round" />
      {frac > 0 ? (
        <path d={arcPath(cx, cy, r, START_DEG, end)} fill="none" stroke={color || 'url(#goalRingGrad)'} strokeWidth={stroke} strokeLinecap="round" />
      ) : null}
      <text x={cx} y={cy - 4} textAnchor="middle" dominantBaseline="middle" fontSize={size * 0.2} fontWeight={700} fontFamily={theme.font.mono} fill={theme.text.primary}>
        {has ? `${Math.round(frac * 100)}%` : '—'}
      </text>
      <text x={cx} y={cy + size * 0.15} textAnchor="middle" fontSize={9} fontWeight={600} letterSpacing={1} fill={theme.text.muted}>
        {has ? 'FUNDED' : 'NO TARGET'}
      </text>
    </svg>
  )
}

function Stat({ label, value, suffix, color }) {
  return (
    <div className="min-w-0">
      <div className="label-sm mb-1">{label}</div>
      <div className="flex items-baseline gap-1">
        <span className="val-lg truncate" style={color ? { color } : undefined}>{value}</span>
        {suffix ? <span className="text-[0.7rem] text-[#8A9CB5]">{suffix}</span> : null}
      </div>
    </div>
  )
}

function TimelineBar({ progress, targetDate, yearsLeft }) {
  const has = progress != null && Number.isFinite(progress)
  const pct = has ? clamp(progress, 0, 1) * 100 : 0
  const when = fmtDate(targetDate)
  return (
    <div className="mt-5">
      <div className="mb-2 flex items-center justify-between gap-2">
        <span className="label-sm">Today</span>
        <span className="text-[10px] text-[#8A9CB5]">
          {has ? `${Math.round(pct)}% of target funded` : 'Progress unavailable'}
        </span>
        <span className="label-sm">{when || 'Target date'}</span>
      </div>
      <div className="relative h-2 rounded-full bg-[rgba(255,255,255,0.06)]">
        <div className="absolute inset-y-0 left-0 rounded-full" style={{ width: `${pct}%`, background: 'linear-gradient(90deg,#4A7FB3,#7BA8D0)' }} />
        <div
          className="absolute top-1/2 h-3.5 w-3.5 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-[#0A0A0A] bg-[#7BA8D0]"
          style={{ left: `${pct}%` }}
        />
      </div>
      <p className="mt-1.5 text-[10px] leading-relaxed text-[#8A9CB5]">
        {yearsLeft != null ? `${yearsLeft.toFixed(1)} years to ${when || 'the target'}. ` : ''}
        Corpus progress toward the target — not a return projection.
      </p>
    </div>
  )
}

/**
 * Goal-reaching centerpiece: funding ring + horizon timeline + required CAGR
 * read against the horizon baseline. All figures come from stored goal data.
 */
export default function GoalCard({
  goal,
  progress,
  yearsLeft,
  requiredCagr,
  baseline,
  verdict,
  onPlanGoal,
  onAddContribution,
}) {
  if (!goal) {
    return (
      <Panel
        title="Goal Progress"
        subtitle="No primary goal yet"
        className="animate-fade-in lg:col-span-2"
      >
        <EmptyState
          title="No goal set"
          reason="Add a target amount and date to track funded progress and the return you need."
        />
        <div className="flex justify-center">
          <Button variant="primary" size="md" onClick={onPlanGoal}>
            Set a goal
          </Button>
        </div>
      </Panel>
    )
  }

  const target = toNum(goal.target_amount)
  const current = toNum(goal.funded_amount) ?? (toNum(goal.current_corpus) ?? 0)
  const sip = toNum(goal.monthly_sip_allocation)
  const hasTarget = target != null && target > 0
  const hasRequired = requiredCagr != null && Number.isFinite(requiredCagr)

  return (
    <Panel
      title="Goal Progress"
      subtitle={goal.goal_name || 'Primary goal'}
      action={verdict ? <Badge variant={verdict.variant} size="md">{verdict.label}</Badge> : null}
      className="animate-fade-in lg:col-span-2"
    >
      <div className="grid grid-cols-1 items-center gap-6 md:grid-cols-[auto,1fr]">
        <ProgressRing progress={progress} />

        <div className="min-w-0">
          <div className="grid grid-cols-2 gap-x-6 gap-y-4 sm:grid-cols-4">
            <Stat label="Target" value={hasTarget ? `₹${formatCompact(target)}` : '—'} color={theme.text.primary} />
            <Stat label="Funded" value={hasTarget ? `₹${formatCompact(current)}` : '—'} color={theme.accent.light} />
            <Stat label="Years left" value={yearsLeft != null ? yearsLeft.toFixed(1) : '—'} suffix="y" />
            <Stat label="Monthly SIP" value={sip != null ? `₹${formatCompact(sip)}` : '—'} />
          </div>

          <TimelineBar progress={progress} targetDate={goal.target_date} yearsLeft={yearsLeft} />

          {hasTarget && current === 0 && (
            <p className="mt-2 text-[10px] leading-relaxed text-[#8A9CB5]">
              No funded amount recorded yet — record your current corpus or a contribution below to
              move this off 0%.
            </p>
          )}

          <div className="mt-3 flex flex-wrap items-center gap-2">
            {onAddContribution && (
              <Button variant="subtle" size="sm" onClick={onAddContribution}>
                + Add contribution
              </Button>
            )}
            <Button variant="ghost" size="sm" onClick={onPlanGoal}>
              Manage goals
            </Button>
          </div>

          {goal.recent_contributions?.length > 0 && (
            <div className="mt-4 border-t pt-3" style={{ borderColor: theme.border.whiteLow }}>
              <div className="label-sm mb-2">Recent contributions</div>
              <ul className="m-0 flex list-none flex-col gap-1.5 p-0">
                {goal.recent_contributions.map((c) => (
                  <li key={c.id} className="flex items-center justify-between gap-3 text-[0.8rem]">
                    <span className="text-[#94A3B8]">
                      {new Date(c.contributed_on).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' })}
                      {c.note ? <span className="text-[#8A9CB5]"> · {c.note}</span> : null}
                    </span>
                    <span className="font-mono tabular-nums" style={{ color: theme.positive.light }}>
                      +₹{formatCompact(c.amount)}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          )}

          <div
            className="mt-4 flex flex-wrap items-center gap-x-6 gap-y-2 rounded-lg border px-4 py-3"
            style={{
              borderColor: verdict ? verdict.border : theme.border.whiteLow,
              background: verdict ? verdict.bgSoft : 'rgba(255,255,255,0.02)',
            }}
          >
            <div>
              <div className="label-sm">Required CAGR</div>
              <div className="val-lg" style={{ color: verdict ? verdict.color : theme.text.primary }}>
                {hasRequired ? (requiredCagr <= 0.0001 ? 'On track' : `${(requiredCagr * 100).toFixed(2)}%`) : '—'}
              </div>
            </div>
            <div>
              <div className="label-sm">Horizon baseline</div>
              <div className="val-lg text-[#94A3B8]">
                {baseline != null ? `~${(baseline * 100).toFixed(0)}%` : '—'}
              </div>
            </div>
            <p className="min-w-[200px] flex-1 text-[10px] leading-relaxed text-[#8A9CB5]">
              {hasRequired && verdict
                ? verdict.note
                : 'Required return has not been computed for this goal — no estimate is shown rather than a guessed one.'}
              {' '}Baseline is a platform horizon assumption, not a guarantee.
            </p>
          </div>
        </div>
      </div>
    </Panel>
  )
}
