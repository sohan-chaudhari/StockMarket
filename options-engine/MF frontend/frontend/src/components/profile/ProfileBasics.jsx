import { useState } from 'react'
import { updateProfile } from '../../api/investor'
import { useInvestorMutation } from './useInvestorMutations'
import SectionCard from './SectionCard'
import { Field, NumberInput, Select, InfoRow } from './Fields'
import SipInput from '../inputs/SipInput'
import { formatCompact, toNum } from '../../lib/format'

const LIQUIDITY_OPTIONS = [
  { value: 'HIGH', label: 'High — may need money soon' },
  { value: 'MEDIUM', label: 'Medium — a few years' },
  { value: 'LOW', label: 'Low — long-term only' },
]

const TAX_OPTIONS = [5, 20, 30]

function initialDraft(profile) {
  return {
    investment_horizon_years: profile?.investment_horizon_years ?? '',
    liquidity_need: profile?.liquidity_need ?? 'MEDIUM',
    tax_bracket: profile?.tax_bracket != null ? String(profile.tax_bracket) : '30',
    monthly_sip_capacity: profile?.monthly_sip_capacity ?? '',
  }
}

/** Basics: horizon, liquidity, tax band and monthly SIP capacity. */
export default function ProfileBasics({ profile }) {
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState(() => initialDraft(profile))
  const { mutate, isPending, error } = useInvestorMutation(updateProfile)

  const startEdit = () => {
    setDraft(initialDraft(profile))
    setEditing(true)
  }

  const set = (key) => (event) => setDraft((d) => ({ ...d, [key]: event.target.value }))
  const setValue = (key) => (value) => setDraft((d) => ({ ...d, [key]: value }))

  const save = () => {
    const patch = {
      investment_horizon_years: Math.max(0, Math.round(toNum(draft.investment_horizon_years) ?? 0)),
      liquidity_need: draft.liquidity_need,
      tax_bracket: Math.round(toNum(draft.tax_bracket) ?? 30),
      monthly_sip_capacity: Math.max(0, toNum(draft.monthly_sip_capacity) ?? 0),
    }
    mutate(patch, { onSuccess: () => setEditing(false) })
  }

  const horizon = toNum(profile?.investment_horizon_years)
  const sip = toNum(profile?.monthly_sip_capacity)

  return (
    <SectionCard
      title="Basics"
      subtitle="Horizon, liquidity and investing capacity"
      editing={editing}
      onEdit={startEdit}
      onCancel={() => setEditing(false)}
      onSave={save}
      saving={isPending}
    >
      {editing ? (
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <Field label="Investment horizon (years)" hint="How long you can stay invested.">
            <NumberInput min="0" step="1" value={draft.investment_horizon_years} onChange={set('investment_horizon_years')} />
          </Field>
          <Field label="Liquidity need" hint="How soon you may need to access the money.">
            <Select value={draft.liquidity_need} onChange={set('liquidity_need')}>
              {LIQUIDITY_OPTIONS.map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Tax bracket (%)" hint="Your marginal income-tax slab.">
            <Select value={draft.tax_bracket} onChange={set('tax_bracket')}>
              {TAX_OPTIONS.map((t) => (
                <option key={t} value={t}>
                  {t}%
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Monthly SIP capacity" hint="What you can invest each month.">
            <SipInput value={draft.monthly_sip_capacity} onChange={setValue('monthly_sip_capacity')} />
          </Field>
          {error ? <p className="text-[0.75rem] text-[#E89191] sm:col-span-2">{error.message || 'Could not save changes.'}</p> : null}
        </div>
      ) : (
        <div>
          <InfoRow label="Investment horizon">{horizon != null ? `${horizon} years` : '—'}</InfoRow>
          <InfoRow label="Liquidity need">{profile?.liquidity_need || '—'}</InfoRow>
          <InfoRow label="Tax bracket">{profile?.tax_bracket != null ? `${profile.tax_bracket}%` : '—'}</InfoRow>
          <InfoRow label="Monthly SIP capacity" last>
            {sip != null ? `₹${formatCompact(sip)}` : '—'}
          </InfoRow>
        </div>
      )}
    </SectionCard>
  )
}
