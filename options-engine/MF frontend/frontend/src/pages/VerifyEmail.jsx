import { useCallback, useEffect, useRef, useState } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import AuthLayout from '../components/auth/AuthLayout'
import { Button } from '../components/ui'
import { verifyEmail, resendVerification } from '../api/auth'
import OtpInput from '../components/auth/OtpInput'
import { broadcastVerified, clearPendingSignup, onVerifiedElsewhere } from '../lib/authChannel'
import userMessage from '../lib/apiError'

/**
 * Verify an email address.
 *
 * Two things this page must get right, both learned the hard way:
 *
 *  1. **The 6-digit code alone is enough.** It previously demanded an "Account ID" as well, which
 *     the user has no way to know - so anyone who typed the code instead of clicking the link
 *     (most people, and everyone on a phone) sat looking at a correct code and a disabled button.
 *     The id is now optional and only used when the link supplies it.
 *
 *  2. **Clicking the emailed link verifies immediately.** It used to pre-fill the field and then
 *     wait for a button press, so the link appeared to do nothing at all.
 */
export default function VerifyEmail() {
  const [params] = useSearchParams()
  const navigate = useNavigate()

  const urlToken = params.get('token') || ''
  const urlUid = params.get('uid') || ''
  // The address being verified. Comes from the signup flow or the "Verify now" link on login.
  // It is DISPLAYED, never typed - see the resend block for why.
  const accountEmail = params.get('email') || ''

  const [code, setCode] = useState(urlToken)
  const [clearSignal, setClearSignal] = useState(0)
  const [state, setState] = useState('idle')   // idle | verifying | done | error
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [resendBusy, setResendBusy] = useState(false)
  const [resendCooldown, setResendCooldown] = useState(0)
  const autoRan = useRef(false)

  const submit = useCallback(async (token, uid) => {
    if (!token || state === 'verifying' || state === 'done') return
    setState('verifying')
    setError('')
    try {
      await verifyEmail(uid ? Number(uid) : null, token)
      // Tell every OTHER open tab (the signup wizard, typically) that this account is verified.
      // Without this the original tab sits on the code screen forever.
      broadcastVerified(uid)
      clearPendingSignup()
      setState('done')
    } catch (err) {
      setState('error')
      setError(userMessage(err, 'That code is invalid or has expired.'))
    }
  }, [state])

  // Arriving from the emailed link: verify straight away, without a button press.
  useEffect(() => {
    if (autoRan.current || !urlToken) return
    autoRan.current = true
    submit(urlToken, urlUid)
  }, [urlToken, urlUid, submit])

  // Another tab verified the account. Stop waiting on the code screen.
  useEffect(() => {
    const off = onVerifiedElsewhere((userId) => {
      if (urlUid && String(urlUid) !== String(userId)) return
      clearPendingSignup()
      setState('done')
    })
    return off
  }, [urlUid])

  // Once verified, show the tick briefly, then go to sign-in.
  useEffect(() => {
    if (state !== 'done') return undefined
    const t = setTimeout(() => navigate('/login', { replace: true }), 1800)
    return () => clearTimeout(t)
  }, [state, navigate])

  async function resend() {
    if (!accountEmail || resendBusy || resendCooldown > 0) return
    setResendBusy(true)
    setNotice('')
    setError('')
    try {
      await resendVerification(accountEmail)
      setNotice('A new code is on its way.')
      setClearSignal((n) => n + 1)
      // Mirror the server's per-address limit so the button does not invite a 429.
      setResendCooldown(60)
    } catch (err) {
      setNotice(
        err?.response?.status === 429
          ? 'A code was already sent. Please wait a few minutes.'
          : 'Could not reach the server. Please try again.',
      )
    } finally {
      setResendBusy(false)
    }
  }

  useEffect(() => {
    if (resendCooldown <= 0) return undefined
    const t = setTimeout(() => setResendCooldown((s) => s - 1), 1000)
    return () => clearTimeout(t)
  }, [resendCooldown])

  return (
    <AuthLayout
      title="Verify your email"
      subtitle="Open the link in your email, or enter the 6-digit code below."
      footer={
        <Link to="/login" className="text-[#7BA8D0] underline-offset-2 hover:underline">
          Back to sign in
        </Link>
      }
    >
      <div>

        {state === 'done' ? (
          <div className="mt-6 rounded-lg border border-[rgba(79,209,197,0.28)] bg-[rgba(79,209,197,0.06)] p-6 text-center">
            <div
              aria-hidden="true"
              className="mx-auto flex h-12 w-12 items-center justify-center rounded-full
                         border-2 border-[#4FD1C5] bg-[rgba(79,209,197,0.12)] text-2xl text-[#4FD1C5]"
            >
              ✓
            </div>
            <p role="status" className="mt-4 text-[0.95rem] font-semibold text-[#E5E7EB]">
              Email verified
            </p>
            <p className="mt-1.5 text-[0.8rem] text-[#8FA3B8]">Taking you to sign in…</p>
            <div className="mt-4">
              <Button variant="primary" size="sm" onClick={() => navigate('/login', { replace: true })}>
                Sign in now
              </Button>
            </div>
          </div>
        ) : (
          <>
            <p className="mt-1.5 text-[0.85rem] leading-relaxed text-[#8A9CB5]">
              Open the link in your email, or enter the 6-digit code below.
            </p>

            <form
              onSubmit={(e) => { e.preventDefault(); submit(code, urlUid) }}
              className="mt-6 space-y-4"
            >
              <div>
                <label className="mb-2 block text-[0.75rem] uppercase tracking-wide text-[#8A9CB5]">
                  Verification code
                </label>
                {/* Six boxes instead of one field: auto-advance, backspace-walks-back, and pasting
                    the whole code fills every box. `autoComplete="one-time-code"` lets iOS and
                    Android offer the code from the notification. */}
                <OtpInput
                  onComplete={(c) => { setCode(c); submit(c, urlUid) }}
                  disabled={state === 'verifying'}
                  clearSignal={clearSignal}
                />
                <p className="mt-2 text-[0.75rem] text-[#8A9CB5]">
                  Just the code — no account ID needed.
                </p>
              </div>

              {error && (
                <p className="rounded-md border border-[rgba(229,62,62,0.3)] bg-[rgba(229,62,62,0.08)] px-3 py-2 text-[0.8rem] text-[#FCA5A5]">
                  {error}
                </p>
              )}

              <Button type="submit" variant="primary" size="md"
                      disabled={state === 'verifying' || code.length < 6}>
                {state === 'verifying' ? 'Verifying…' : 'Verify email'}
              </Button>
            </form>

            <div className="mt-8 border-t border-[rgba(148,163,184,0.12)] pt-6">
              <p className="text-[0.8rem] text-[#8A9CB5]">Didn&apos;t get it? Send another.</p>
              {accountEmail ? (
                <>
                  {/* The address is SHOWN, not editable. A free-text field here let anyone make our
                      domain send mail to any address - a spam relay wearing our reputation. The
                      resend is pinned to the account being verified. */}
                  <p className="mt-2 rounded-md border border-[rgba(148,163,184,0.14)] bg-[#0B0F14] px-3 py-2
                                text-[0.85rem] text-[#CBD5E1]">
                    {accountEmail}
                  </p>
                  <div className="mt-3">
                    <Button type="button" variant="subtle" size="sm" onClick={resend}
                            disabled={resendBusy || resendCooldown > 0}>
                      {resendCooldown > 0
                        ? `Resend in ${resendCooldown}s`
                        : (resendBusy ? 'Sending…' : 'Resend code')}
                    </Button>
                  </div>
                </>
              ) : (
                <p className="mt-2 text-[0.8rem] text-[#8FA3B8]">
                  Open this page from the link in your email, or{' '}
                  <Link to="/login" className="text-[#7BA8D0] underline-offset-2 hover:underline">
                    sign in
                  </Link>{' '}
                  and use <em>Verify now</em>.
                </p>
              )}
              {notice && <p className="mt-2 text-[0.75rem] text-[#8FA3B8]">{notice}</p>}
            </div>
          </>
        )}

      </div>
    </AuthLayout>
  )
}
