import { useState } from 'react'
import { Link, useNavigate, useSearchParams, useLocation } from 'react-router-dom'
import { Mail, Lock, Eye, EyeOff } from 'lucide-react'
import { login as loginApi } from '../../services/authApi'
import useAuthStore from '../../stores/authStore'
import AuthLayout from '../../components/ui/AuthLayout'
import Field from '../../components/ui/Field'

export default function LoginPage() {
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [showPassword, setShowPassword] = useState(false)
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)
  const [searchParams] = useSearchParams()
  const navigate = useNavigate()
  const location = useLocation()
  const setAuth = useAuthStore((s) => s.setAuth)

  const verified = searchParams.get('verified')
  const reset = searchParams.get('reset')
  const successMsg = verified === '1' ? 'Email verified. Please sign in.'
    : (reset === '1' || location.state?.resetSuccess) ? 'Password reset. Please sign in.' : null

  const handleSubmit = async (e) => {
    e.preventDefault()
    setError('')
    setLoading(true)
    try {
      const res = await loginApi({ email, password })
      setAuth(res.access_token, { email: res.user.email, user_id: res.user.user_id })
      navigate('/')
    } catch (err) {
      setError(err.message)
    } finally {
      setLoading(false)
    }
  }

  return (
    <AuthLayout title="Sign In" subtitle="Access the institutional dashboard" error={error}>
      {successMsg && (
        <div style={{
          background: 'var(--accent-10)',
          border: '1px solid var(--accent-20)',
          borderRadius: '8px',
          padding: '0.6rem 0.8rem',
          fontSize: 'var(--type-sm)',
          color: 'var(--color-accent-blue)',
          marginBottom: '1rem',
        }}>{successMsg}</div>
      )}
      <form onSubmit={handleSubmit} style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
        {/* CP-08: both fields now render the shared Field (36px height, one label
            style, icon padding from --field-pad-icon) instead of a hand-built
            label + positioned icon + input trio that differed from every other
            form in the app. */}
        <Field
          label="Email"
          type="email"
          icon={Mail}
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          autoComplete="email"
          required
        />
        <Field
          label="Password"
          type={showPassword ? 'text' : 'password'}
          icon={Lock}
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          autoComplete="current-password"
          required
          trailing={(
            <button
              type="button"
              onClick={() => setShowPassword(!showPassword)}
              aria-label={showPassword ? 'Hide password' : 'Show password'}
              style={{
                background: 'none', border: 'none', cursor: 'pointer',
                color: 'var(--text-muted)', padding: '4px', display: 'flex', alignItems: 'center',
                minHeight: 28, minWidth: 28, justifyContent: 'center',
              }}
            >
              {showPassword ? <EyeOff size={14} /> : <Eye size={14} />}
            </button>
          )}
        />
        <button type="submit" disabled={loading} style={{
          width: '100%', height: 40,
          background: loading ? 'var(--accent-30)' : 'var(--color-accent)',
          border: 'none', borderRadius: '8px', color: 'var(--bg-color)', fontSize: 'var(--type-body)',
          fontWeight: 600, cursor: loading ? 'not-allowed' : 'pointer',
          fontFamily: 'var(--font-body)', marginTop: '0.5rem',
        }}>
          {loading ? 'Signing in...' : 'Sign In'}
        </button>
      </form>
      <div style={{
        marginTop: '1.5rem', display: 'flex', flexDirection: 'column', gap: '0.6rem',
        textAlign: 'center', fontSize: 'var(--type-sm)',
      }}>
        <Link to="/forgot-password" style={{ color: 'var(--color-accent-blue)', textDecoration: 'none' }}>
          Forgot password?
        </Link>
        <span style={{ color: 'var(--color-text-secondary)' }}>
          No account?{' '}
          <Link to="/signup" style={{ color: 'var(--color-accent-blue)', textDecoration: 'none' }}>Sign up</Link>
        </span>
      </div>
    </AuthLayout>
  )
}
