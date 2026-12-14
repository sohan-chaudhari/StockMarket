/**
 * ConfirmModal — the platform's confirmation dialog.
 *
 * CP-06: this used to be a bespoke overlay with no `role="dialog"`, no
 * `aria-modal`, no focus trap and no focus restore, and it mutated styles through
 * `onMouseOver`/`onMouseOut` (audit A-06 + U-13). It now renders through the
 * shared `Dialog` primitive, which owns the ARIA contract, the focus trap, Escape
 * and focus restore — so every confirm dialog in the app behaves identically.
 *
 * Usage:
 *   <ConfirmModal
 *     open={open}
 *     title="Delete Strategy"
 *     message="This will permanently delete the saved strategy."
 *     confirmLabel="Delete"
 *     confirmDanger
 *     onConfirm={…}
 *     onCancel={…}
 *   />
 */
import { X } from 'lucide-react'
import Dialog from './Dialog'
import { Button } from './Button'

export default function ConfirmModal({
  open,
  title,
  message,
  detail,          // optional secondary paragraph, smaller text
  confirmLabel = 'Confirm',
  cancelLabel = 'Cancel',
  confirmDanger = false,
  loading = false,
  onConfirm,
  onCancel,
}) {
  const confirmBg = confirmDanger ? 'rgba(232,145,145,0.15)' : 'rgba(92,214,138,0.12)'
  const confirmBorder = confirmDanger ? 'rgba(232,145,145,0.45)' : 'rgba(92,214,138,0.35)'
  const confirmColor = confirmDanger ? 'var(--signal-bearish)' : 'var(--signal-bullish)'

  const close = () => { if (!loading) onCancel?.() }

  return (
    <Dialog
      open={open}
      onClose={close}
      title={title}
      closeOnEscape={!loading}
      closeOnBackdrop={!loading}
      panelStyle={{
        background: 'var(--color-bg-elevated)',
        border: '1px solid var(--color-border)',
        borderRadius: 'var(--radius-md)',
        boxShadow: 'var(--shadow-lg)',
        width: 400,
        maxWidth: 'calc(100vw - 40px)',
        padding: '20px 22px',
        fontFamily: 'var(--font-mono)',
      }}
    >
      {/* Header */}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '14px' }}>
        <h3 style={{
          fontFamily: 'var(--font-heading)',
          fontSize: '1rem',
          fontWeight: 600,
          color: confirmDanger ? 'var(--signal-bearish)' : 'var(--text-primary-alt)',
          margin: 0,
          letterSpacing: '0.01em',
        }}>
          {title}
        </h3>
        <button
          type="button"
          onClick={close}
          aria-label="Close dialog"
          style={{
            background: 'none', border: 'none', cursor: loading ? 'not-allowed' : 'pointer',
            color: 'var(--text-muted)', padding: 4,
            display: 'flex', alignItems: 'center', borderRadius: 4,
            opacity: loading ? 0.5 : 1,
          }}
        >
          <X size={15} />
        </button>
      </div>

      {/* Message */}
      <p style={{
        fontSize: 'var(--type-body)',
        color: 'var(--text-secondary)',
        lineHeight: 1.6,
        margin: '0 0 12px',
      }}>
        {message}
      </p>

      {/* Optional detail */}
      {detail && (
        <p style={{
          fontSize: 'var(--type-sm)',
          color: 'var(--text-muted)',
          lineHeight: 1.6,
          margin: '0 0 16px',
          padding: '8px 10px',
          background: 'rgba(255,255,255,0.04)',
          borderRadius: 6,
          borderLeft: '2px solid var(--color-border)',
        }}>
          {detail}
        </p>
      )}

      {/* Buttons — CP-02: both actions use the shared Button primitive, so the
          confirm dialog's controls match every other primary/danger action. */}
      <div style={{ display: 'flex', gap: '8px', marginTop: detail ? 4 : 6 }}>
        <Button
          variant="ghost"
          size="md"
          onClick={close}
          disabled={loading}
          style={{ flex: 1 }}
        >
          {cancelLabel}
        </Button>
        <Button
          variant={confirmDanger ? 'danger' : 'primary'}
          size="md"
          onClick={onConfirm}
          disabled={loading}
          style={{ flex: 1 }}
        >
          {loading ? 'Please wait…' : confirmLabel}
        </Button>
      </div>
    </Dialog>
  )
}
