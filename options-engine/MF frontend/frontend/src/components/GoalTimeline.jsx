import { Panel, Badge } from './ui'

/**
 * Goal timeline card (MASTER_PLAN Phase F) — invested date → today → horizon.
 *
 * Pure presentation over dates already known on the page: no projection is
 * invented. The on/off-track badge is driven by the caller's feasibility verdict
 * (the goal planner's own deterministic output), never by a new model here.
 */

const STATUS = {
  feasible: { variant: 'green', label: 'On track' },
  aggressive: { variant: 'amber', label: 'Aggressive' },
  infeasible: { variant: 'red', label: 'Off track' },
}

function toDate(d) {
  if (!d) return null
  const dt = d instanceof Date ? d : new Date(d)
  return Number.isNaN(dt.getTime()) ? null : dt
}

function fmtDate(d) {
  const dt = toDate(d)
  if (!dt) return '—'
  return dt.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' })
}

export default function GoalTimeline({ startDate, horizonDate, status, className = '' }) {
  const start = toDate(startDate)
  const horizon = toDate(horizonDate)
  const today = new Date()

  if (!start || !horizon || horizon <= start) {
    return (
      <Panel title="Goal Timeline" className={className}>
        <p className="text-xs text-[#8A9CB5]">
          Provide a valid horizon (and start date) to draw the goal timeline.
        </p>
      </Panel>
    )
  }

  const total = horizon.getTime() - start.getTime()
  const elapsed = Math.min(Math.max(today.getTime() - start.getTime(), 0), total)
  const pct = total > 0 ? (elapsed / total) * 100 : 0
  const yearsLeft = Math.max(0, (horizon.getTime() - today.getTime()) / (365.25 * 24 * 3600 * 1000))
  const meta = STATUS[status] || null

  return (
    <Panel
      title="Goal Timeline"
      subtitle={`${fmtDate(start)} → ${fmtDate(horizon)}`}
      action={meta ? <Badge variant={meta.variant} size="md">{meta.label}</Badge> : null}
      className={className}
    >
      <div className="relative py-6">
        {/* track */}
        <div className="relative h-1 rounded bg-[rgba(255,255,255,0.06)]">
          <div
            className="absolute left-0 top-0 h-1 rounded"
            style={{ width: `${pct}%`, background: 'linear-gradient(90deg,#4A7FB3,#7BA8D0)' }}
          />
          {/* today marker */}
          <div className="absolute top-1/2 -translate-y-1/2" style={{ left: `${pct}%` }}>
            <div className="h-3 w-3 -translate-x-1/2 rounded-full border-2 border-[#0A0A0A] bg-[#7BA8D0]" />
          </div>
        </div>

        {/* endpoints */}
        <div className="mt-3 flex items-start justify-between">
          <div className="text-left">
            <div className="label-xs">Invested</div>
            <div className="val-sm text-[#E5E7EB]">{fmtDate(start)}</div>
          </div>
          <div className="text-center">
            <div className="label-xs">Today</div>
            <div className="val-sm text-[#7BA8D0]">{fmtDate(today)}</div>
          </div>
          <div className="text-right">
            <div className="label-xs">Horizon</div>
            <div className="val-sm text-[#E5E7EB]">{fmtDate(horizon)}</div>
          </div>
        </div>
      </div>

      <p className="mt-1 text-[0.75rem] text-[#94A3B8]">
        {yearsLeft.toFixed(1)} years remaining · {pct.toFixed(0)}% of the horizon elapsed.
        {meta ? ` Status: ${meta.label.toLowerCase()} per the goal planner's feasibility check.` : ''}
      </p>
    </Panel>
  )
}
