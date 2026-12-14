import { useState } from 'react'
import { updateProfile } from '../../api/investor'
import { useInvestorMutation } from './useInvestorMutations'
import SectionCard from './SectionCard'
import { Field, TextInput, Select, InfoRow } from './Fields'
import { Badge } from '../ui'
import { theme } from '../../lib/theme'
import { clamp, toNum } from '../../lib/format'

const REACTION_OPTIONS = [
  { value: 'STAY', label: 'Hold steady' },
  { value: 'BUY_MORE', label: 'Buy more at lower prices' },
  { value: 'SELL_PARTIAL', label: 'Sell a portion' },
  { value: 'SELL', label: 'Sell' },
  { value: 'SELL_ALL', label: 'Sell everything' },
]

function reactionLabel(value) {
  return REACTION_OPTIONS.find((o) => o.value === value)?.label || value || '—'
}

function initialDraft(dna) {
  const sectors = Array.isArray(dna?.exclude_sectors) ? dna.exclude_sectors : []
  return {
    equity_comfort: dna?.equity_comfort != null ? String(dna.equity_comfort) : '60',
    market_volatility_reaction: dna?.market_volatility_reaction || 'STAY',
    exclude_sectors: sectors.join(', '),
  }
}

function parseSectors(text) {
  return String(text || '')
    .split(',')
    .map((s) => s.trim().toUpperCase())
    .filter(Boolean)
}

/** Risk & preferences: equity comfort, volatility reaction and exclusions. */
export default function ProfileRisk({ dna }) {
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState(() => initialDraft(dna))
  const { mutate, isPending, error } = useInvestorMutation(updateProfile)

  const startEdit = () => {
    setDraft(initialDraft(dna))
    setEditing(true)
  }

  const set = (key) => (event) => setDraft((d) => ({ ...d, [key]: event.target.value }))

  const save = () => {
    const comfort = clamp(Math.round(toNum(draft.equity_comfort) ?? 60), 0, 100)
    mutate({
      equity_comfort: comfort,
      market_volatility_reaction: draft.market_volatility_reaction,
      exclude_sectors: parseSectors(draft.exclude_sectors),
    }, { onSuccess: () => setEditing(false) })
  }

  const comfort = toNum(dna?.equity_comfort)
  const sectors = Array.isArray(dna?.exclude_sectors) ? dna.exclude_sectors : []
  const comfortPct = comfort != null ? clamp(comfort, 0, 100) : null
  const comfortColor = comfortPct == null ? theme.text.muted : comfortPct >= 60 ? theme.positive.base : comfortPct >= 35 ? theme.accent.light : theme.warning.base

  return (
    <SectionCard
      title="Risk & Preferences"
      subtitle="Your appetite for equity and drawdowns"
      editing={editing}
      onEdit={startEdit}
      onCancel={() => setEditing(false)}
      onSave={save}
      saving={isPending}
    >
      {editing ? (
        <div className="flex flex-col gap-5">
          <Field label={`Equity comfort — ${draft.equity_comfort || 0}%`} hint="Share of the portfolio you are comfortable holding in equities.">
            <input
              type="range"
              min="0"
              max="100"
              step="1"
              value={draft.equity_comfort}
              onChange={set('equity_comfort')}
              className="w-full accent-[#4A7FB3]"
              aria-label="Equity comfort"
            />
          </Field>
          <Field label="Market volatility reaction" hint="What you would do if your portfolio fell 30% in a year.">
            <Select value={draft.market_volatility_reaction} onChange={set('market_volatility_reaction')}>
              {REACTION_OPTIONS.map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </Select>
          </Field>
          <Field
            label="Exclude sectors"
            hint="Recorded for disclosure. Sector exclusion is not yet applied to recommendation eligibility."
          >
            <TextInput
              type="text"
              placeholder="e.g. Tobacco, Gambling"
              value={draft.exclude_sectors}
              onChange={set('exclude_sectors')}
            />
          </Field>
          {error ? <p className="text-[0.75rem] text-[#E89191]">{error.message || 'Could not save changes.'}</p> : null}
        </div>
      ) : (
        <div>
          <div className="border-b border-[rgba(255,255,255,0.04)] py-3">
            <div className="mb-2 flex items-baseline justify-between gap-2">
              <span className="text-[0.8rem] text-[#94A3B8]">Equity comfort</span>
              <span className="font-mono text-[0.8rem] font-semibold tabular-nums" style={{ color: comfortColor }}>
                {comfortPct != null ? `${comfortPct}%` : '—'}
              </span>
            </div>
            <div className="h-1.5 overflow-hidden rounded bg-[rgba(255,255,255,0.06)]">
              <div className="h-full rounded" style={{ width: `${comfortPct ?? 0}%`, background: comfortColor }} />
            </div>
          </div>
          <InfoRow label="Market volatility reaction">{reactionLabel(dna?.market_volatility_reaction)}</InfoRow>
          <InfoRow label="Excluded sectors" last>
            {sectors.length === 0 ? (
              <span className="text-[#8A9CB5]">None</span>
            ) : (
              <span className="flex flex-wrap justify-end gap-1.5">
                {sectors.map((s) => (
                  <Badge key={s} variant="amber">
                    {s}
                  </Badge>
                ))}
              </span>
            )}
          </InfoRow>
          {sectors.length > 0 && (
            <p className="mt-2 text-[0.7rem] leading-relaxed text-[#C9B473]">
              These are recorded and disclosed, but the recommendation universe does not yet apply
              sector exclusions. Do not treat them as an enforced constraint.
            </p>
          )}
        </div>
      )}
    </SectionCard>
  )
}
