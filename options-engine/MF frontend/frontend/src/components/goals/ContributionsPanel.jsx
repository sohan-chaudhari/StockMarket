import { useState } from 'react'
import { addContribution, deleteContribution } from '../../api/investor'
import { useApiQuery } from '../../lib/query'
import { useInvestorMutation } from '../profile/useInvestorMutations'
import { Button, SkeletonLoader, LoadingOverlay } from '../ui'
import { Field, TextInput } from '../profile/Fields'
import AmountInput from '../inputs/AmountInput'
import { theme } from '../../lib/theme'
import { formatCompact, toNum } from '../../lib/format'

const today = () => new Date().toISOString().slice(0, 10)
const MIN_CONTRIB = 1000
const MAX_CONTRIB = 500000000

function fmtDate(value) {
  if (!value) return '—'
  const d = new Date(value)
  if (Number.isNaN(d.getTime())) return value
  return d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' })
}

const CONTRIB_KEYS = ['investor-contributions']

/**
 * Dated top-ups for a single goal. Adding or removing a contribution invalidates
 * the contributions cache plus the goals/profile caches (via useInvestorMutation)
 * so funded amounts recompute everywhere.
 */
export default function ContributionsPanel({ goalId }) {
  const [amount, setAmount] = useState('')
  const [contributedOn, setContributedOn] = useState(today())
  const [note, setNote] = useState('')

  const query = useApiQuery(['investor-contributions', goalId], `/investor/goals/${goalId}/contributions`)
  const addMutation = useInvestorMutation(
    (payload) => addContribution(goalId, payload),
    { invalidateKeys: CONTRIB_KEYS },
  )
  const deleteMutation = useInvestorMutation(deleteContribution, { invalidateKeys: CONTRIB_KEYS })

  const contributions = query.data?.contributions || []
  const total = contributions.reduce((sum, c) => sum + (toNum(c.amount) ?? 0), 0)
  const amt = toNum(amount)
  const valid = amt != null && amt >= MIN_CONTRIB && amt <= MAX_CONTRIB

  const submit = (event) => {
    event.preventDefault()
    if (!valid) return
    const payload = { amount: amt }
    if (contributedOn) payload.contributed_on = contributedOn
    if (note.trim()) payload.note = note.trim()
    addMutation.mutate(payload, {
      onSuccess: () => {
        setAmount('')
        setNote('')
        setContributedOn(today())
      },
    })
  }

  return (
    <div className="relative mt-4 rounded-lg border border-[rgba(255,255,255,0.06)] bg-[rgba(255,255,255,0.02)] p-4">
      <div className="mb-3 flex items-center justify-between gap-3">
        <div className="label-md">Contributions</div>
        <span className="val-sm">
          {contributions.length} logged · ₹{formatCompact(total)}
        </span>
      </div>

      <form onSubmit={submit} className="mb-4 grid grid-cols-1 items-start gap-3 sm:grid-cols-[1.1fr,1fr,1.4fr,auto]">
        <Field label="Amount (₹1,000 – ₹50 Cr)">
          <AmountInput value={amount} onChange={setAmount} min={MIN_CONTRIB} max={MAX_CONTRIB} placeholder="5,000" />
        </Field>
        <Field label="Date">
          <TextInput type="date" value={contributedOn} onChange={(e) => setContributedOn(e.target.value)} />
        </Field>
        <Field label="Note (optional)">
          <TextInput type="text" maxLength={200} placeholder="e.g. monthly top-up" value={note} onChange={(e) => setNote(e.target.value)} />
        </Field>
        <div className="pt-0 sm:pt-[1.5rem]">
          <Button type="submit" variant="primary" size="md" disabled={addMutation.isPending || !valid} className="w-full sm:w-auto">
            Add
          </Button>
        </div>
      </form>

      {addMutation.isError ? (
        <p className="mb-3 text-[0.75rem] text-[#E89191]">
          {addMutation.error?.message || 'Could not add the contribution.'}
        </p>
      ) : null}

      {query.isLoading ? (
        <SkeletonLoader lines={2} />
      ) : query.isError ? (
        <p className="text-[0.8rem] text-[#E89191]">Could not load contributions.</p>
      ) : contributions.length === 0 ? (
        <p className="text-[0.8rem] text-[#8A9CB5]">
          No contributions logged yet — add actual top-ups to track funded progress (the monthly SIP is only a plan).
        </p>
      ) : (
        <ul className="m-0 list-none divide-y divide-[rgba(255,255,255,0.04)] p-0">
          {contributions.map((c) => (
            <li key={c.id} className="flex items-center justify-between gap-4 py-2.5">
              <div className="min-w-0">
                <div className="val-md" style={{ color: theme.positive.light }}>
                  +₹{formatCompact(toNum(c.amount) ?? 0)}
                </div>
                <div className="truncate text-[0.75rem] text-[#8A9CB5]">
                  {fmtDate(c.contributed_on)}
                  {c.note ? ` · ${c.note}` : ''}
                </div>
              </div>
              <Button
                variant="subtle"
                size="sm"
                className="!text-[#E89191]"
                disabled={deleteMutation.isPending}
                onClick={() => deleteMutation.mutate(c.id)}
              >
                Delete
              </Button>
            </li>
          ))}
        </ul>
      )}

      <LoadingOverlay show={addMutation.isPending || deleteMutation.isPending} label="Saving…" />
    </div>
  )
}
