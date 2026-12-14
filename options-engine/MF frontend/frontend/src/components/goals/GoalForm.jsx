import { useState } from 'react'
import { Button } from '../ui'
import { Field, TextInput, NumberInput, Select, Checkbox } from '../profile/Fields'
import AmountInput from '../inputs/AmountInput'
import SipInput from '../inputs/SipInput'
import { toNum } from '../../lib/format'
import { GOAL_TYPES } from './goalTypes'

export const MIN_TARGET = 100000       // ₹1 lakh
export const MAX_TARGET = 500000000    // ₹50 crore
const currentYear = new Date().getFullYear()

function toDraft(initial) {
  const g = initial || {}
  return {
    goal_name: g.goal_name ?? '',
    goal_type: g.goal_type ?? 'WEALTH',
    target_year: g.target_date ? Number(String(g.target_date).slice(0, 4)) : currentYear + 10,
    target_amount: g.target_amount ?? '',
    monthly_sip_allocation: g.monthly_sip_allocation ?? '',
    current_corpus: g.current_corpus ?? '',
    is_primary: Boolean(g.is_primary),
  }
}

function draftToPayload(draft) {
  return {
    goal_name: draft.goal_name.trim(),
    goal_type: draft.goal_type,
    target_date: draft.target_year ? `${draft.target_year}-12-31` : '',
    target_amount: toNum(draft.target_amount),
    monthly_sip_allocation: toNum(draft.monthly_sip_allocation) ?? 0,
    current_corpus: toNum(draft.current_corpus) ?? 0,
    is_primary: draft.is_primary,
  }
}

/**
 * Add/edit goal form. Amounts use the Cr/L unit input; SIP uses live grouping +
 * a plain-language reading. Target must be between ₹1 lakh and ₹50 crore.
 */
export default function GoalForm({ initial, onSubmit, onCancel, submitting = false, error, submitLabel = 'Save goal' }) {
  const [draft, setDraft] = useState(() => toDraft(initial))
  const set = (key) => (event) => {
    const value = event.target.type === 'checkbox' ? event.target.checked : event.target.value
    setDraft((d) => ({ ...d, [key]: value }))
  }
  const setValue = (key) => (value) => setDraft((d) => ({ ...d, [key]: value }))

  const payload = draftToPayload(draft)
  const targetInRange = payload.target_amount != null && payload.target_amount >= MIN_TARGET && payload.target_amount <= MAX_TARGET
  const valid = Boolean(payload.goal_name) && targetInRange && Boolean(payload.target_date)

  const submit = (event) => {
    event.preventDefault()
    if (!valid || submitting) return
    onSubmit(payload)
  }

  return (
    <form onSubmit={submit} className="flex flex-col gap-4">
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <Field label="Goal name">
          <TextInput type="text" placeholder="e.g. Retirement corpus" value={draft.goal_name} onChange={set('goal_name')} maxLength={100} />
        </Field>
        <Field label="Goal type">
          <Select value={draft.goal_type} onChange={set('goal_type')}>
            {GOAL_TYPES.map((t) => (
              <option key={t.value} value={t.value}>
                {t.label}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Target year" hint={`Between ${currentYear + 1} and ${currentYear + 70}.`}>
          <NumberInput
            type="number"
            min={currentYear + 1}
            max={currentYear + 70}
            placeholder="2050"
            value={draft.target_year}
            onChange={set('target_year')}
          />
        </Field>
        <Field label="Target amount (₹1 L – ₹50 Cr)">
          <AmountInput
            value={draft.target_amount}
            onChange={setValue('target_amount')}
            min={MIN_TARGET}
            max={MAX_TARGET}
            placeholder="50"
          />
        </Field>
        <Field label="Monthly SIP">
          <SipInput value={draft.monthly_sip_allocation} onChange={setValue('monthly_sip_allocation')} />
        </Field>
        <Field label="Current corpus" hint="Opening balance already set aside.">
          <AmountInput value={draft.current_corpus} onChange={setValue('current_corpus')} min={0} max={MAX_TARGET} placeholder="5" />
        </Field>
      </div>

      <Checkbox label="Make this my primary goal" checked={draft.is_primary} onChange={set('is_primary')} />

      {error ? <p className="text-[0.75rem] text-[#E89191]">{error.message || 'Could not save the goal.'}</p> : null}

      <div className="flex items-center gap-2">
        <Button type="submit" variant="primary" size="md" disabled={!valid || submitting}>
          {submitting ? 'Saving…' : submitLabel}
        </Button>
        {onCancel ? (
          <Button type="button" variant="subtle" size="md" onClick={onCancel} disabled={submitting}>
            Cancel
          </Button>
        ) : null}
      </div>
    </form>
  )
}
