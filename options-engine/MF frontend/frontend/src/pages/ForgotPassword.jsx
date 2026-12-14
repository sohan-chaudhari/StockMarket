import { useState } from 'react'
import { Link } from 'react-router-dom'
import AuthLayout from '../components/auth/AuthLayout'
import { Button } from '../components/ui'
import { forgotPassword } from '../api/auth'

/**
 * Request a password reset.
 *
 * The success message is IDENTICAL whether or not the address belongs to an account. That is
 * deliberate and is the whole point of this page: a distinguishable response ("no account with that
 * email") is an account-enumeration oracle - an attacker learns who banks here, which is itself
 * sensitive for a financial product. The server enforces the same thing; this page must not undo it
 * by rendering a different message based on anything it can observe.
 */
export default function ForgotPassword() {
  const [email, setEmail] = useState('')
  const [sent, setSent] = useState(false)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  async function submit(e) {
    e.preventDefault()
    if (!email.trim() || busy) return
    setBusy(true)
    setError('')
    try {
      await forgotPassword(email.trim())
      setSent(true)
    } catch (err) {
      // Only a transport/rate-limit failure is shown. A 200 is shown as sent regardless of whether
      // the account exists - see the note above.
      setError(
        err?.response?.status === 429
          ? 'Too many requests. Please wait a few minutes and try again.'
          : 'Could not reach the server. Please try again.',
      )
    } finally {
      setBusy(false)
    }
  }

  return (
    <AuthLayout
      title="Reset your password"
      subtitle="Enter the email you signed up with and we will send a reset code."
      footer={
        <>
          Remembered it?{' '}
          <Link to="/login" className="text-[#7BA8D0] underline-offset-2 hover:underline">
            Back to sign in
          </Link>
        </>
      }
    >
      <div className="space-y-4">

        {sent ? (
          <div className="mt-6 rounded-lg border border-[rgba(79,209,197,0.28)] bg-[rgba(79,209,197,0.06)] p-5">
            <p className="text-[0.85rem] font-medium text-[#E5E7EB]">Check your email</p>
            <p className="mt-1.5 text-[0.8rem] leading-relaxed text-[#8FA3B8]">
              If an account exists for <span className="text-[#CBD5E1]">{email}</span>, a reset code
              is on its way. It expires in 30 minutes and can be used once.
            </p>
            <p className="mt-3 text-[0.75rem] text-[#8A9CB5]">
              Nothing after a few minutes? Check spam, or{' '}
              <button
                type="button"
                onClick={() => setSent(false)}
                className="text-[#7BA8D0] underline-offset-2 hover:underline"
              >
                try another address
              </button>.
            </p>
          </div>
        ) : (
          <form onSubmit={submit} className="mt-6 space-y-4">
            <div>
              <label htmlFor="fp-email" className="mb-1.5 block text-[0.75rem] uppercase tracking-wide text-[#8A9CB5]">
                Email
              </label>
              <input
                id="fp-email"
                type="email"
                autoComplete="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                className="w-full rounded-md border border-[rgba(148,163,184,0.18)] bg-[#0B0F14] px-3 py-2
                           text-[0.85rem] text-[#E5E7EB] outline-none focus:border-[#4A7FB3]"
                placeholder="you@example.com"
              />
            </div>

            {error && (
              <p className="rounded-md border border-[rgba(229,62,62,0.3)] bg-[rgba(229,62,62,0.08)] px-3 py-2 text-[0.8rem] text-[#FCA5A5]">
                {error}
              </p>
            )}

            <Button type="submit" variant="primary" size="md" disabled={busy || !email.trim()}>
              {busy ? 'Sending…' : 'Send reset code'}
            </Button>
          </form>
        )}

      </div>
    </AuthLayout>
  )
}
