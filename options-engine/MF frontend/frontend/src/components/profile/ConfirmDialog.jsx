import { useId } from 'react'
import { Button } from '../ui'
import Dialog from '../ui/Dialog'

/**
 * Confirm dialog for consequential actions (UX-003). Built on the shared accessible `Dialog`
 * primitive, so it traps focus, closes on Escape and restores focus to whatever opened it.
 *
 * `secondaryLabel` renders an optional second, explicit path (e.g. "Delete permanently" alongside
 * the default soft archive). `effect` states plainly **what the action changes** — the audit found
 * several financial actions committing with no explanation of their consequence.
 */
export default function ConfirmDialog({
  open,
  title,
  message,
  effect,
  confirmLabel = 'Confirm',
  cancelLabel = 'Cancel',
  onConfirm,
  onCancel,
  danger = false,
  secondaryLabel,
  onSecondary,
  busy = false,
}) {
  const titleId = useId()
  const bodyId = useId()
  return (
    <Dialog
      open={open}
      onClose={busy ? undefined : onCancel}
      closeOnBackdrop={!busy}
      labelledBy={titleId}
      describedBy={message || effect ? bodyId : undefined}
    >
      <h3 id={titleId} className="text-[0.95rem] font-semibold text-[#E5E7EB]">{title}</h3>
      {(message || effect) ? (
        <div id={bodyId}>
          {message ? <p className="mt-2 text-[0.8rem] leading-relaxed text-[#94A3B8]">{message}</p> : null}
          {effect ? (
            <p className="mt-2 rounded-md border border-[rgba(201,180,115,0.28)] bg-[rgba(201,180,115,0.06)] px-3 py-2 text-[0.75rem] leading-relaxed text-[#C9B473]">
              {effect}
            </p>
          ) : null}
        </div>
      ) : null}
      <div className="mt-5 flex flex-wrap items-center justify-end gap-2">
        <Button variant="subtle" onClick={onCancel} disabled={busy}>
          {cancelLabel}
        </Button>
        {secondaryLabel ? (
          <Button variant="ghost" onClick={onSecondary} disabled={busy}>
            {secondaryLabel}
          </Button>
        ) : null}
        <Button
          variant="primary"
          onClick={onConfirm}
          disabled={busy}
          className={
            danger
              ? '!border-[rgba(232,145,145,0.25)] !bg-[rgba(232,145,145,0.12)] !text-[#E89191] hover:!bg-[rgba(232,145,145,0.2)]'
              : ''
          }
        >
          {busy ? 'Working…' : confirmLabel}
        </Button>
      </div>
    </Dialog>
  )
}
