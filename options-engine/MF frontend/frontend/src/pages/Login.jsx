import { useState } from 'react'
import { Link, useLocation, useNavigate } from 'react-router-dom'
import { Envelope, Lock, Eye, EyeSlash } from '../components/icons'
import { useAuth } from '../context/AuthContext'
import AuthLayout from '../components/auth/AuthLayout'
import { Button } from '../components/ui'
import { safeReturnPath } from '../lib/returnTo'
import userMessage from '../lib/apiError'

export default function Login() {
  const { login } = useAuth()
  const navigate = useNavigate()
  const location = useLocation()
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [showPassword, setShowPassword] = useState(false)
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)

  // UX-005: where to go after signing in — an explicit `?next=` (set by the 401 interceptor or the
  // route guard), else the route we were redirected from, else the dashboard. Normalised so it can
  // only be an in-app path.
  const returnTo = safeReturnPath(new URLSearchParams(location.search).get('next'))
    || safeReturnPath(location.state?.from)
    || '/dashboard'

  // Set by ResetPassword on success, and by the legacy ?reset=1 query param. Both are read so an
  // in-flight link from the old flow still works.
  const resetSuccess = Boolean(location.state?.resetSuccess)
    || new URLSearchParams(location.search).get('reset') === '1'

  // Set by the signup wizard on success. The user just verified; say so rather than dropping them
  // on a bare login form wondering whether it worked.
  const justVerified = new URLSearchParams(location.search).get('verified') === '1'

  // "Please verify your email" is a dead end unless the page offers a way to actually do it. The
  // error text alone told the user what was wrong and gave them nowhere to go.
  const needsVerify = /verify your email/i.test(error)

  const handleSubmit = async (e) => {
    e.preventDefault()
    setError('')
    setLoading(true)
    try {
      await login(email, password)
      // Return the user to the task they were in, not always the dashboard (UX-005).
      navigate(returnTo, { replace: true })
    } catch (err) {
      setError(userMessage(err, 'Login failed. Please try again.'))
    } finally {
      setLoading(false)
    }
  }

  return (
    <AuthLayout
      title="Sign in"
      subtitle="Access your investment dashboard"
      footer={
        <>
          No account?{' '}
          <Link to="/register" className="text-[#7BA8D0] no-underline hover:text-[#AEC0D8]">Create one</Link>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        {/* The plain error banner. Suppressed when the error is "verify your email" - that case
            renders below with a link to actually go and do it. */}
        {error && !needsVerify && (
          <div
            role="alert"
            className="mb-4 rounded-lg border border-[rgba(232,145,145,0.25)] bg-[rgba(232,145,145,0.08)] px-3 py-2.5 text-[0.75rem] text-[#E89191]"
          >
            {error}
          </div>
        )}

        <form onSubmit={handleSubmit} className="flex flex-col gap-4" noValidate>
          <div>
            <label htmlFor="login-email" className="label-md mb-1.5 block">Email</label>
            <div className="relative">
              <Envelope size={14} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-[#94A3B8]" />
              <input
                id="login-email"
                name="email"
                type="email"
                autoComplete="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                required
                aria-invalid={error ? true : undefined}
                placeholder="you@example.com"
                className="input-glass pl-9"
              />
            </div>
          </div>

          <div>
            <label htmlFor="login-password" className="label-md mb-1.5 block">Password</label>
            <div className="relative">
              <Lock size={14} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-[#94A3B8]" />
              <input
                id="login-password"
                name="password"
                type={showPassword ? 'text' : 'password'}
                autoComplete="current-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                required
                aria-invalid={error ? true : undefined}
                placeholder="••••••••"
                className="input-glass pl-9 pr-10"
              />
              <button
                type="button"
                onClick={() => setShowPassword(!showPassword)}
                aria-label={showPassword ? 'Hide password' : 'Show password'}
                aria-pressed={showPassword}
                className="absolute right-2 top-1/2 flex h-6 w-6 -translate-y-1/2 items-center justify-center border-none bg-transparent p-1 text-[#94A3B8] hover:text-[#CBD2DC]"
              >
                {showPassword ? <EyeSlash size={14} /> : <Eye size={14} />}
              </button>
            </div>
            <div className="mt-2 text-right">
              <Link
                to="/forgot-password"
                className="text-[0.75rem] text-[#7BA8D0] no-underline hover:text-[#AEC0D8]"
              >
                Forgot password?
              </Link>
            </div>
          </div>

          {justVerified && (
            <p className="rounded-md border border-[rgba(79,209,197,0.3)] bg-[rgba(79,209,197,0.08)] px-3 py-2 text-[0.8rem] text-[#9AE6DC]">
              Email verified — sign in to continue.
            </p>
          )}

          {resetSuccess && (
            <p className="rounded-md border border-[rgba(79,209,197,0.3)] bg-[rgba(79,209,197,0.08)] px-3 py-2 text-[0.8rem] text-[#9AE6DC]">
              Password updated. Sign in with your new password.
            </p>
          )}

          {needsVerify && (
            <p className="rounded-md border border-[rgba(214,158,46,0.3)] bg-[rgba(214,158,46,0.08)] px-3 py-2 text-[0.8rem] text-[#E8C27A]">
              {error}{' '}
              <Link
                to={`/verify-email${email ? `?email=${encodeURIComponent(email)}` : ''}`}
                className="font-medium text-[#E8C27A] underline underline-offset-2"
              >
                Verify now →
              </Link>
            </p>
          )}

          <Button type="submit" variant="primary" size="md" className="mt-1 w-full" disabled={loading}>
            {loading ? 'Signing in…' : 'Sign in'}
          </Button>
        </form>

      </div>
    </AuthLayout>
  )
}
