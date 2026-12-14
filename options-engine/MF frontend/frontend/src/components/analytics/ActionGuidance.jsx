import { Badge } from '../ui'
import { deriveAction } from './actionShared'

/**
 * Action guidance (MASTER_PLAN Phase F).
 *
 * Renders the deterministic Start / Pause / Exit prompt for one holding, with a
 * "why" and the cost/tax context. Prefers the backend `action_guidance` object
 * (which includes the certified closure overlay); when that is absent it derives
 * the same rule client-side from fields already present on the fund row.
 */

const ACTION_VARIANT = { START: 'green', PAUSE: 'amber', EXIT: 'red' }

export default function ActionGuidance({ guidance, fund, className = '' }) {
  const g = guidance || deriveAction(fund)
  if (!g) return null
  const variant = ACTION_VARIANT[g.action] || 'default'
  const factors = g.factors || {}

  return (
    <div
      className={`rounded-lg border px-3 py-2.5 ${className}`}
      style={{
        borderColor: g.action === 'START' ? 'rgba(92,214,138,0.25)'
          : g.action === 'PAUSE' ? 'rgba(201,180,115,0.25)' : 'rgba(232,145,145,0.25)',
        background: g.action === 'START' ? 'rgba(92,214,138,0.05)'
          : g.action === 'PAUSE' ? 'rgba(201,180,115,0.05)' : 'rgba(232,145,145,0.05)',
      }}
    >
      <div className="flex items-center gap-2">
        <Badge variant={variant} size="md">{g.action}</Badge>
        <span className="text-[0.7rem] uppercase tracking-wider text-[#8A9CB5]">Action guidance</span>
      </div>
      <p className="mt-1.5 text-[0.8rem] leading-relaxed text-[#CBD2DC]">{g.why}</p>

      <div className="mt-2 flex flex-wrap gap-x-3 gap-y-1 text-[10px] text-[#8A9CB5]">
        {Object.entries(factors).map(([k, v]) => (
          <span key={k} className="font-mono">
            {k.replace(/_/g, ' ')}: <span className="text-[#94A3B8]">{String(v)}</span>
          </span>
        ))}
      </div>

      {(g.cost_note || g.tax_note) && (
        <div className="mt-1.5 flex flex-col gap-0.5 text-[10px] text-[#8A9CB5]">
          {g.cost_note && <span>{g.cost_note}</span>}
          {g.tax_note && <span>{g.tax_note}</span>}
        </div>
      )}

      {g.disclosure && (
        <p className="mt-1.5 text-[9px] leading-relaxed text-[#8A9CB5]">{g.disclosure}</p>
      )}
    </div>
  )
}
