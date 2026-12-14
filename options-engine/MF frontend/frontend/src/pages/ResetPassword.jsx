import { useState } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import AuthLayout from '../components/auth/AuthLayout'
import { Button } from '../components/ui'
import PasswordChecklist, { usePasswordRules, passwordIsValid } from '../components/auth/PasswordChecklist'
import PasswordInput from '../components/auth/PasswordInput'
import { resetPassword } from '../api/auth'

/**
 * Set a new password from a reset link or code.
 *
 * Accepts BOTH the emailed link (`?token=…&uid=…`) and a manually typed 6-digit code, because the
 * user who opens their mail on a phone while resetting on a laptop cannot click the link. Same
 * reasoning as the email carrying both.
 */
export default function ResetPassword() {
  const [params] = useSearchParams()
  const navigate = useNavigate()
  const rules = usePasswordRules()

  const [token, setToken] = useState(params.get('token') || '')
  // Read-only: it comes from the link and is never edited (the Account ID field is gone).
  const userId = params.get('uid') || ''
  const [password, setPassword] = useState('')
  const [confirm, setConfirm] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  const strong = passwordIsValid(password, rules)
  const matches = confirm.length > 0 && password === confirm
  // `userId` is deliberately NOT required: the emailed code alone is enough (see the API). Demanding
  // an account id the user cannot know was the same mistake as on the verify page.
  const canSubmit = Boolean(token && strong && matches)

  async function submit(e) {
    e.preventDefault()
    if (!canSubmit || busy) return
    setBusy(true)
    setError('')
    try {
      await resetPassword(userId ? Number(userId) : null, token, password)
      navigate('/login', { replace: true, state: { resetSuccess: true } })
    } catch (err) {
      setError(
        err?.response?.data?.error
          || (err?.response?.status === 429
            ? 'Too many attempts. Please wait a few minutes.'
            : 'That reset link is invalid or has expired. Request a new one.'),
      )
    } finally {
      setBusy(false)
    }
  }

  return (
    <AuthLayout
      title="Choose a new password"
      subtitle="Setting a new password signs you out of every other device."
      footer={
        <>
          Link expired?{' '}
          <Link to="/forgot-password" className="text-[#7BA8D0] underline-offset-2 hover:underline">
            Request a new one
          </Link>
        </>
      }
    >
      <form onSubmit={submit} className="space-y-4">
          {/* When the link carried the token, it is already filled and this stays out of the way.
              When the user typed a code from the email, they enter both here. */}
          {!params.get('token') && (
            <div>
              <label htmlFor="rp-token" className="mb-1.5 block text-[0.75rem] uppercase tracking-wide text-[#8A9CB5]">
                Reset code
              </label>
              <input
                id="rp-token"
                value={token}
                onChange={(e) => setToken(e.target.value.trim())}
                inputMode="numeric"
                autoComplete="one-time-code"
                className="w-full rounded-md border border-[rgba(148,163,184,0.18)] bg-[#0B0F14] px-3 py-2
                           text-center font-mono text-[1.05rem] tracking-[0.35em] text-[#E5E7EB]
                           outline-none focus:border-[#4A7FB3]"
                placeholder="000000"
              />
              <p className="mt-1.5 text-[0.75rem] text-[#8A9CB5]">
                Just the code from the email — no account ID needed.
              </p>
            </div>
          )}

          <div>
            <label htmlFor="rp-password" className="mb-1.5 block text-[0.75rem] uppercase tracking-wide text-[#8A9CB5]">
              New password
            </label>
            <PasswordInput
              id="rp-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              autoComplete="new-password"
              className={strong
                ? 'border-[rgba(79,209,197,0.55)] shadow-[0_0_0_3px_rgba(79,209,197,0.14),0_0_20px_rgba(79,209,197,0.28)]'
                : 'border-[rgba(148,163,184,0.18)]'}
            />
            <PasswordChecklist password={password} rules={rules} />
          </div>

          <div>
            <label htmlFor="rp-confirm" className="mb-1.5 block text-[0.75rem] uppercase tracking-wide text-[#8A9CB5]">
              Confirm password
            </label>
            <PasswordInput
              id="rp-confirm"
              value={confirm}
              onChange={(e) => setConfirm(e.target.value)}
              autoComplete="new-password"
              className={matches
                ? 'border-[rgba(79,209,197,0.55)] shadow-[0_0_0_3px_rgba(79,209,197,0.14),0_0_20px_rgba(79,209,197,0.28)]'
                : 'border-[rgba(148,163,184,0.18)]'}
            />
            {confirm.length > 0 && !matches && (
              <p className="mt-1.5 text-[0.75rem] text-[#FCA5A5]">Passwords do not match</p>
            )}
          </div>

          {error && (
            <p className="rounded-md border border-[rgba(229,62,62,0.3)] bg-[rgba(229,62,62,0.08)] px-3 py-2 text-[0.8rem] text-[#FCA5A5]">
              {error}
            </p>
          )}

          <Button type="submit" variant="primary" size="md" disabled={!canSubmit || busy}>
            {busy ? 'Updating…' : 'Set new password'}
          </Button>
      </form>
    </AuthLayout>
  )
}
