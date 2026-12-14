import { useState } from 'react'
import { addContribution } from '../../api/investor'
import { useInvestorMutation } from '../profile/useInvestorMutations'
import { Button, LoadingOverlay, Dialog } from '../ui'
import AmountInput from '../inputs/AmountInput'

const todayStr = () => new Date().toISOString().slice(0, 10)

/** Quick "log money toward a goal" dialog. Funded = current_corpus + contributions. */
export default function ContributionDialog({ open, goal, onClose, onAdded }) {
  const [amount, setAmount] = useState('')
  const [date, setDate] = useState(todayStr())
  const [note, setNote] = useState('')

  const mutation = useInvestorMutation(({ amount: amt, contributed_on, note: n }) =>
    addContribution(goal.id, { amount: amt, contributed_on, note: n }),
  )

  if (!open || !goal) return null
  const valid = Number(amount) >= 1000 && Number(amount) <= 500000000

  const submit = (event) => {
    event.preventDefault()
    if (!valid || mutation.isPending) return
    mutation.mutate(
      { amount: Number(amount), contributed_on: date, note: note || undefined },
      {
        onSuccess: () => {
          setAmount('')
          setNote('')
          onAdded?.()
          onClose?.()
        },
      },
    )
  }

  return (
    // UI-33: migrated to the shared Dialog — it hand-rolled the overlay, so Escape did nothing and
    // focus was never trapped or restored.
    <Dialog open={open} onClose={onClose} labelledBy="contribution-dialog-title" panelClassName="max-w-md">
      <h2 id="contribution-dialog-title" className="label-md mb-1">Add contribution</h2>
      <p className="mb-3 text-[0.85rem] text-[#94A3B8]">{goal.goal_name}</p>
      <form onSubmit={submit} className="flex flex-col gap-3">
        <label className="block">
          <span className="label-md mb-1.5 block">Amount (₹1,000 – ₹50 Cr)</span>
          <AmountInput value={amount} onChange={setAmount} min={1000} max={500000000} placeholder="5,000" />
        </label>
        <label className="block">
          <span className="label-md mb-1.5 block">Date</span>
          <input type="date" className="input-glass" value={date} max={todayStr()} onChange={(e) => setDate(e.target.value)} />
        </label>
        <label className="block">
          <span className="label-md mb-1.5 block">Note (optional)</span>
          <input type="text" className="input-glass" value={note} maxLength={200} onChange={(e) => setNote(e.target.value)} />
        </label>
        {mutation.isError ? (
          <p className="text-[0.75rem] text-[#E89191]">{mutation.error?.message || 'Could not add the contribution.'}</p>
        ) : null}
        <div className="flex items-center gap-2">
          <Button type="submit" variant="primary" size="md" disabled={!valid || mutation.isPending}>
            Add contribution
          </Button>
          <Button type="button" variant="ghost" size="md" onClick={onClose}>
            Cancel
          </Button>
        </div>
      </form>
      <LoadingOverlay show={mutation.isPending} label="Adding…" />
    </Dialog>
  )
}
