import { Panel, Badge, Button, LoadingOverlay } from '../ui'
import GoalRing from './GoalRing'
import ContributionsPanel from './ContributionsPanel'
import { goalTypeLabel } from './goalTypes'
import { theme } from '../../lib/theme'
import { formatCompact, toNum } from '../../lib/format'

function fmtDate(value) {
  if (!value) return '—'
  const d = new Date(value)
  if (Number.isNaN(d.getTime())) return value
  return d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' })
}

function Stat({ label, value, suffix, color }) {
  return (
    <div className="min-w-0">
      <div className="label-sm mb-1">{label}</div>
      <div className="flex items-baseline gap-1">
        <span className="val-lg truncate" style={color ? { color } : undefined}>
          {value}
        </span>
        {suffix ? <span className="text-[0.7rem] text-[#8A9CB5]">{suffix}</span> : null}
      </div>
    </div>
  )
}

/**
 * One goal card: funding ring, funded vs target, required CAGR, horizon and the
 * per-goal actions. Progress comes only from stored data; a missing target shows
 * an honest "No target" rather than a fabricated figure.
 */
export default function GoalCard({
  goal,
  expanded,
  onToggle,
  onEdit,
  onSetPrimary,
  onDelete,
  editSlot,
  isUpdating = false,
  isSaving = false,
}) {
  const target = toNum(goal.target_amount)
  const current = toNum(goal.current_corpus) ?? 0
  const contribTotal = toNum(goal.contributions_total) ?? 0
  const funded = toNum(goal.funded_amount) ?? current + contribTotal
  const hasTarget = target != null && target > 0
  const requiredCagr = toNum(goal.required_cagr)
  const years = toNum(goal.years_remaining)
  const progress = toNum(goal.progress_pct)
  const sip = toNum(goal.monthly_sip_allocation)

  if (editSlot) {
    return (
      <div className="relative">
        <Panel title="Edit goal" subtitle={goal.goal_name} className="animate-fade-in">
          {editSlot}
        </Panel>
        <LoadingOverlay show={isSaving} label="Saving…" />
      </div>
    )
  }

  return (
    <div className="relative">
      <Panel className="animate-fade-in">
        <div className="flex flex-col gap-5 sm:flex-row sm:items-center">
          <div className="mx-auto sm:mx-0">
            <GoalRing progressPct={progress} />
          </div>

          <div className="min-w-0 flex-1">
            <div className="mb-4 flex flex-wrap items-center gap-2">
              <h3 className="m-0 text-[1.05rem] font-semibold text-[#E5E7EB]">{goal.goal_name}</h3>
              <Badge variant="purple">{goalTypeLabel(goal.goal_type)}</Badge>
              {goal.is_primary ? <Badge variant="blue">Primary</Badge> : null}
            </div>

            <div className="grid grid-cols-2 gap-x-6 gap-y-4 sm:grid-cols-4">
              <Stat label="Funded" value={`₹${formatCompact(funded)}`} color={theme.accent.light} />
              <Stat label="Target" value={hasTarget ? `₹${formatCompact(target)}` : '—'} />
              <Stat
                label="Required CAGR"
                value={requiredCagr != null ? `${(requiredCagr * 100).toFixed(2)}%` : '—'}
                color={requiredCagr != null ? theme.accent.light : undefined}
              />
              <Stat label="Years left" value={years != null ? years.toFixed(1) : '—'} suffix={years != null ? 'y' : ''} />
            </div>

            <div className="mt-4 flex flex-wrap items-center gap-x-6 gap-y-2 text-[0.75rem] text-[#94A3B8]">
              <span>
                Target date <span className="font-mono text-[#E5E7EB]">{fmtDate(goal.target_date)}</span>
              </span>
              <span>
                Monthly SIP <span className="font-mono text-[#E5E7EB]">{sip != null ? `₹${formatCompact(sip)}` : '—'}</span>
              </span>
              <span>
                Contributions <span className="font-mono text-[#E5E7EB]">{goal.contributions_count ?? 0}</span>
              </span>
            </div>

            <div className="mt-4 flex flex-wrap items-center gap-2">
              <Button variant="ghost" onClick={onEdit} disabled={isUpdating}>
                Edit
              </Button>
              {!goal.is_primary ? (
                <Button variant="primary" onClick={onSetPrimary} disabled={isUpdating}>
                  Set primary
                </Button>
              ) : null}
              <Button
                variant="subtle"
                className="!text-[#E89191]"
                onClick={onDelete}
                disabled={isUpdating}
              >
                Delete
              </Button>
              <Button variant="subtle" onClick={onToggle} className="ml-auto">
                {expanded ? 'Hide contributions' : 'Contributions'}
              </Button>
            </div>
          </div>
        </div>

        {expanded ? <ContributionsPanel goalId={goal.id} /> : null}
      </Panel>
      <LoadingOverlay show={isUpdating} label="Updating…" />
    </div>
  )
}
