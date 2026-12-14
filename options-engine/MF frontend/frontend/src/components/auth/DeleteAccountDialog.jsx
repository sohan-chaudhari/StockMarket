import { useEffect, useRef, useState } from 'react'
import { Button } from '../ui'
import PasswordInput from './PasswordInput'
import { deleteAccount } from '../../api/auth'

/**
 * Delete-account confirmation.
 *
 * Two deliberate safeguards, because this is the one irreversible action in the product:
 *
 *   1. **Typed confirmation.** The user must type DELETE. A stray click cannot destroy an account.
 *   2. **Current password.** A session token alone must not be enough - a stolen laptop with an
 *      open session should not be able to delete the account. Only the real owner has the password.
 *
 * Escape and click-outside close it, and the confirm button stays disabled until both conditions
 * are met, so the "are you sure" is real rather than decorative.
 */
export default function DeleteAccountDialog({ open, onClose, onDeleted }) {
  const [confirmText, setConfirmText] = useState('')
  const [password, setPassword] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [done, setDone] = useState(false)
  const panelRef = useRef(null)

  useEffect(() => {
    if (!open) return undefined
    setConfirmText('')
    setPassword('')
    setError('')
    setDone(false)
    const onKey = (e) => { if (e.key === 'Escape') onClose() }
    document.addEventListener('keydown', onKey)
    // Belt and braces: Chrome autofills a text input that precedes a password field, and it does so
    // AFTER mount, so clearing once on open is not enough. Clearing again a moment later removes
    // whatever it injected. (The `autoComplete` hints below are the primary fix; this is the net.)
    const t = setTimeout(() => {
      setConfirmText((v) => (v === 'DELETE' ? v : ''))
    }, 120)
    return () => {
      document.removeEventListener('keydown', onKey)
      clearTimeout(t)
    }
  }, [open, onClose])

  if (!open) return null

  if (done) {
    return (
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="del-account-title"
        className="fixed inset-0 z-[100] flex items-center justify-center p-4"
        style={{ background: 'rgba(5,5,5,0.72)', backdropFilter: 'blur(4px)' }}
      >
        <div className="w-full max-w-sm rounded-xl border border-[rgba(79,209,197,0.28)] bg-[#0A0A0A] p-8 text-center">
          <div
            aria-hidden="true"
            className="mx-auto flex h-12 w-12 items-center justify-center rounded-full border-2 border-[#4FD1C5] bg-[rgba(79,209,197,0.12)] text-2xl text-[#4FD1C5]"
          >
            ✓
          </div>
          <p id="del-account-title" role="status" className="mt-4 text-[0.95rem] font-semibold text-[#E5E7EB]">
            Account deleted
          </p>
          <p className="mt-1.5 text-[0.8rem] text-[#8FA3B8]">
            Every session has been ended. Taking you to sign in…
          </p>
        </div>
      </div>
    )
  }

  const ready = confirmText === 'DELETE' && password.length > 0 && !busy

  async function submit() {
    if (!ready) return
    setBusy(true)
    setError('')
    try {
      await deleteAccount(password)
      // Show the tick first, THEN redirect. Confirming an irreversible action and instantly
      // vanishing gives the user no way to tell whether it worked.
      setDone(true)
      setTimeout(() => onDeleted?.(), 1600)
    } catch (err) {
      setError(
        err?.response?.data?.error
          || (err?.response?.status === 429
            ? 'Too many attempts. Please wait a few minutes.'
            : 'Could not delete the account. Please try again.'),
      )
    } finally {
      setBusy(false)
    }
  }

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="del-account-title"
      className="fixed inset-0 z-[100] flex items-center justify-center p-4"
      style={{ background: 'rgba(5,5,5,0.72)', backdropFilter: 'blur(4px)' }}
      onClick={(e) => { if (!panelRef.current?.contains(e.target)) onClose() }}
    >
      <div
        ref={panelRef}
        className="w-full max-w-md rounded-xl border border-[rgba(229,62,62,0.28)] bg-[#0A0A0A] p-6"
      >
        <h2 id="del-account-title" className="text-[1rem] font-semibold text-[#E5E7EB]">
          Delete your account
        </h2>
        <p className="mt-2 text-[0.8rem] leading-relaxed text-[#8FA3B8]">
          This signs you out of every device and deactivates your account. Your records are retained
          for audit, and your email address is released so it can be used again.
        </p>

        <label htmlFor="del-confirm" className="mt-5 block text-[0.75rem] uppercase tracking-wide text-[#8A9CB5]">
          Type <span className="font-mono text-[#FCA5A5]">DELETE</span> to confirm
        </label>
        <input
          id="del-confirm"
          name="del-confirm-phrase"
          value={confirmText}
          onChange={(e) => setConfirmText(e.target.value)}
          type="text"
          // Chrome fills a text input that precedes a password field because it assumes a login
          // form. `one-time-code` is the value that actually stops it - `off` is widely ignored.
          autoComplete="one-time-code"
          autoCorrect="off"
          autoCapitalize="characters"
          spellCheck="false"
          aria-describedby="del-confirm-hint"
          className="mt-1.5 w-full rounded-md border border-[rgba(148,163,184,0.18)] bg-[#0B0F14] px-3 py-3
                     text-center font-mono text-[1.05rem] tracking-[0.3em] text-[#E5E7EB]
                     outline-none focus:border-[#E53E3E]"
          placeholder="DELETE"
        />
        {/* Browsers autofilled the user's email into this box, which made the field look like it
            wanted an address. `autoComplete="off"` alone is widely ignored - the extra hints and the
            explicit centred monospace styling make what is wanted unmistakable. */}
        <p id="del-confirm-hint" className="mt-1.5 text-[0.75rem] text-[#8A9CB5]">
          Type the word DELETE — not your email address.
        </p>

        <label htmlFor="del-password" className="mt-4 block text-[0.75rem] uppercase tracking-wide text-[#8A9CB5]">
          Your current password
        </label>
        <div className="mt-1.5">
          <PasswordInput
            id="del-password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            className="border-[rgba(148,163,184,0.18)] focus:border-[#E53E3E]"
          />
        </div>

        {error && (
          <p className="mt-3 rounded-md border border-[rgba(229,62,62,0.3)] bg-[rgba(229,62,62,0.08)] px-3 py-2 text-[0.8rem] text-[#FCA5A5]">
            {error}
          </p>
        )}

        <div className="mt-5 flex justify-end gap-2">
          <Button variant="ghost" size="sm" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button variant="primary" size="sm" onClick={submit} disabled={!ready}>
            {busy ? 'Deleting…' : 'Delete account'}
          </Button>
        </div>
      </div>
    </div>
  )
}
