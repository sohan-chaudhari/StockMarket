import { useCallback, useEffect, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import AuthLayout from '../components/auth/AuthLayout'
import OtpInput from '../components/auth/OtpInput'
import PasswordChecklist, { usePasswordRules, passwordIsValid } from '../components/auth/PasswordChecklist'
import PasswordInput from '../components/auth/PasswordInput'
import { Button } from '../components/ui'
import { register, verifyEmail, resendVerification } from '../api/auth'
import userMessage from '../lib/apiError'
import {
  broadcastVerified, clearPendingSignup, loadPendingSignup,
  onVerifiedElsewhere, savePendingSignup,
} from '../lib/authChannel'

/**
 * Sign up — a SINGLE-PAGE WIZARD (Phase B1).
 *
 * Ported from the reference's `SignupPage`, which got this right: the whole journey happens on one
 * page (`form → verify → done`) instead of registering, navigating to a separate verify page, and
 * hoping the user finds their way. Navigation between steps is state, not routing — so nothing is
 * lost, and the account id never has to travel through a URL.
 *
 * On success it lands on `/login?verified=1`, which the login page reads to show a confirmation.
 */
export default function Register() {
  const navigate = useNavigate()
  const rules = usePasswordRules()

  const [step, setStep] = useState('form')   // form | verify | done
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [confirm, setConfirm] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  const [account, setAccount] = useState(null)   // {id, email} from the register response
  const [verifyError, setVerifyError] = useState('')
  const [verifying, setVerifying] = useState(false)
  const [notice, setNotice] = useState('')
  const [clearSignal, setClearSignal] = useState(0)

  // RESUME. Switching tabs, or a mobile browser discarding a background tab, unmounted this
  // component and dropped the verification step - the user returned to sign-in with a pending,
  // unverified account and no way to finish. Restoring the pending signup puts them back exactly
  // where they were.
  useEffect(() => {
    const pending = loadPendingSignup()
    if (!pending?.email) return
    setEmail(pending.email)
    setAccount({ id: pending.userId, email: pending.email })
    setStep('verify')
  }, [])

  // Another tab verified this account (e.g. via the emailed link). This tab must not sit on the
  // code screen forever - it never learns anything changed unless it is told.
  useEffect(() => {
    const off = onVerifiedElsewhere((userId) => {
      if (account?.id && String(account.id) !== String(userId)) return
      clearPendingSignup()
      setStep('done')
    })
    return off
  }, [account?.id])

  const strong = passwordIsValid(password, rules)
  const matches = confirm.length > 0 && password === confirm
  const canSubmit = Boolean(email.trim() && strong && matches)

  const submitForm = useCallback(async (e) => {
    e?.preventDefault()
    if (!canSubmit || busy) return
    setBusy(true)
    setError('')
    try {
      const res = await register(email.trim(), password)
      const acct = res?.data?.user || { email: email.trim() }
      setAccount(acct)
      // Persist BEFORE moving on, so a remount can resume. The password is deliberately NOT stored -
      // only what is needed to finish verification.
      savePendingSignup({ email: acct.email || email.trim(), userId: acct.id })
      setStep('verify')            // ← in place. No navigation, nothing lost.
    } catch (err) {
      setError(userMessage(err, 'Registration failed. Please try again.'))
    } finally {
      setBusy(false)
    }
  }, [canSubmit, busy, email, password])

  const submitCode = useCallback(async (code) => {
    if (!code || code.length !== 6 || verifying) return
    setVerifying(true)
    setVerifyError('')
    try {
      // Code only — the server resolves the account from it. No account id is sent.
      await verifyEmail(null, code)
      broadcastVerified(account?.id)
      clearPendingSignup()
      setStep('done')
    } catch (err) {
      setVerifyError(userMessage(err, 'That code is invalid or has expired.'))
    } finally {
      setVerifying(false)
    }
  }, [verifying, account?.id])

  async function resend() {
    const target = account?.email || email.trim()
    if (!target) return
    setNotice('')
    setVerifyError('')
    try {
      await resendVerification(target)
      setNotice('A new code is on its way.')
      setClearSignal((n) => n + 1)
    } catch (err) {
      setNotice(err?.response?.status === 429
        ? 'A code was already sent. Please wait a few minutes.'
        : 'Could not reach the server. Please try again.')
    }
  }

  // Show the tick, then hand over to sign-in.
  useEffect(() => {
    if (step !== 'done') return undefined
    const t = setTimeout(() => navigate('/login?verified=1', { replace: true }), 2000)
    return () => clearTimeout(t)
  }, [step, navigate])

  // ── Step 1: the form ────────────────────────────────────────────────────────
  if (step === 'form') {
    return (
      <AuthLayout
        title="Create your account"
        subtitle="Quantitative mutual fund intelligence, built on point-in-time data."
        footer={<>Already have an account? <Link to="/login" className="text-[#7BA8D0] hover:underline">Sign in</Link></>}
      >
        <form onSubmit={submitForm} className="space-y-4">
          <div>
            <label htmlFor="reg-email" className="mb-1.5 block text-[0.75rem] uppercase tracking-wide text-[#8A9CB5]">Email</label>
            <input
              id="reg-email" type="email" autoComplete="email" required
              value={email} onChange={(e) => setEmail(e.target.value)}
              className="w-full rounded-md border border-[rgba(148,163,184,0.18)] bg-[#0B0F14] px-3 py-2 text-[0.85rem] text-[#E5E7EB] outline-none focus:border-[#4A7FB3]"
              placeholder="you@example.com"
            />
          </div>

          <div>
            <label htmlFor="reg-password" className="mb-1.5 block text-[0.75rem] uppercase tracking-wide text-[#8A9CB5]">Password</label>
            <PasswordInput
              id="reg-password"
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
            <label htmlFor="reg-confirm" className="mb-1.5 block text-[0.75rem] uppercase tracking-wide text-[#8A9CB5]">Confirm password</label>
            <PasswordInput
              id="reg-confirm"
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
            <p className="rounded-md border border-[rgba(229,62,62,0.3)] bg-[rgba(229,62,62,0.08)] px-3 py-2 text-[0.8rem] text-[#FCA5A5]">{error}</p>
          )}

          <Button type="submit" variant="primary" size="md" className="w-full" disabled={!canSubmit || busy}>
            {busy ? 'Creating account…' : 'Create account'}
          </Button>
        </form>
      </AuthLayout>
    )
  }

  // ── Step 2: the code ────────────────────────────────────────────────────────
  if (step === 'verify') {
    return (
      <AuthLayout
        title="Verify your email"
        subtitle={account?.email ? `We sent a 6-digit code to ${account.email}.` : 'Enter the 6-digit code from your email.'}
        footer={<button type="button" onClick={() => setStep('form')} className="text-[#7BA8D0] hover:underline">← Back</button>}
      >
        <OtpInput onComplete={submitCode} disabled={verifying} clearSignal={clearSignal} />

        {verifyError && (
          <p className="mt-4 rounded-md border border-[rgba(229,62,62,0.3)] bg-[rgba(229,62,62,0.08)] px-3 py-2 text-[0.8rem] text-[#FCA5A5]">{verifyError}</p>
        )}
        {notice && <p className="mt-4 text-[0.75rem] text-[#8FA3B8]">{notice}</p>}

        <div className="mt-5 flex items-center justify-between">
          <span className="text-[0.75rem] text-[#8A9CB5]">
            {verifying ? 'Verifying…' : 'The code fills automatically when you paste it.'}
          </span>
          <Button type="button" variant="subtle" size="sm" onClick={resend} disabled={verifying}>
            Resend code
          </Button>
        </div>
      </AuthLayout>
    )
  }

  // ── Step 3: done ────────────────────────────────────────────────────────────
  return (
    <AuthLayout title="" width="max-w-[24rem]">
      <div className="text-center">
        <div
          aria-hidden="true"
          className="mx-auto flex h-14 w-14 items-center justify-center rounded-full border-2 border-[#4FD1C5] bg-[rgba(79,209,197,0.12)] text-3xl text-[#4FD1C5]"
        >
          ✓
        </div>
        <p role="status" className="mt-4 text-[1.05rem] font-semibold text-[#E5E7EB]">Email verified</p>
        <p className="mt-1.5 text-[0.8rem] text-[#8FA3B8]">Your account is active. Taking you to sign in…</p>
        <div className="mt-5">
          <Button variant="primary" size="md" onClick={() => navigate('/login?verified=1', { replace: true })}>
            Sign in now
          </Button>
        </div>
      </div>
    </AuthLayout>
  )
}
