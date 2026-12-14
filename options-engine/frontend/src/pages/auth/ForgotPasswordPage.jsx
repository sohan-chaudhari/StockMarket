import { useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { Mail, ArrowLeft, Check } from 'lucide-react'
import { forgotPassword } from '../../services/authApi'
import AuthLayout from '../../components/ui/AuthLayout'

export default function ForgotPasswordPage() {
  const navigate = useNavigate()
  const [email, setEmail] = useState('')
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)
  const [sent, setSent] = useState(false)

  const handleSubmit = async (e) => {
    e.preventDefault()
    setError('')
    setLoading(true)
    try {
      await forgotPassword({ email })
      sessionStorage.setItem('reset_email', email)
      setSent(true)
    } catch (err) {
      setError(err.message)
    } finally {
      setLoading(false)
    }
  }

  if (sent) {
    return (
      <AuthLayout title="Check Your Email" subtitle="Reset code on its way">
        <div style={{ display: 'flex', flexDirection: 'column', gap: '1.5rem', padding: '0.5rem 0' }}>
          <p style={{ fontSize: 'var(--type-sm)', color: 'var(--color-text-secondary)', textAlign: 'center', lineHeight: 1.6 }}>
            If an account exists for <strong style={{ color: 'var(--color-text-primary)' }}>{email}</strong>,
            a 6-digit reset code has been sent.
          </p>

          <div style={{
            background: 'rgba(232,145,145,0.08)', borderRadius: '8px',
            padding: '0.75rem 1rem', fontSize: 'var(--type-sm)', color: 'var(--color-text-secondary)',
            lineHeight: 1.6,
          }}>
            <strong style={{ color: 'var(--color-negative)' }}>Didn't receive the code?</strong>
            <ul style={{ margin: '0.4rem 0 0 0', paddingLeft: '1.2rem' }}>
              <li>Check your spam / junk folder</li>
              <li>Make sure you entered the correct email address</li>
              <li>You can <button onClick={() => { sessionStorage.removeItem('reset_email'); setSent(false) }}
                style={{ background: 'none', border: 'none', color: 'var(--color-accent-blue)', cursor: 'pointer', textDecoration: 'underline', padding: 0, font: 'inherit' }}>
                try again</button> with a different email
              </li>
            </ul>
          </div>

          <div style={{ display: 'flex', flexDirection: 'column', gap: '0.75rem', alignItems: 'center' }}>
            <button onClick={() => navigate('/reset-password')} style={{
              width: '100%', height: 40,
              background: 'var(--color-accent)', border: 'none', borderRadius: '8px',
              color: 'var(--bg-color)', fontSize: 'var(--type-body)', fontWeight: 600, cursor: 'pointer',
              fontFamily: 'var(--font-body)',
              display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '0.4rem',
            }}>
              <Check size={16} /> Enter Reset Code
            </button>
            <Link to="/login" style={{
              color: 'var(--color-text-secondary)', textDecoration: 'none', fontSize: 'var(--type-sm)',
              display: 'inline-flex', alignItems: 'center', gap: '0.3rem',
            }}>
              <ArrowLeft size={12} /> Back to Sign In
            </Link>
          </div>
        </div>
      </AuthLayout>
    )
  }

  return (
    <AuthLayout title="Reset Password" subtitle="Enter your email to receive a reset code" error={error}>
      <form onSubmit={handleSubmit} style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
        <div>
          <label style={{
            display: 'block', fontSize: 'var(--type-label)', color: 'var(--color-text-secondary)',
            marginBottom: '0.35rem', textTransform: 'uppercase', letterSpacing: '0.05em',
          }}>Email</label>
          <div style={{ position: 'relative' }}>
            <Mail size={14} style={{
              position: 'absolute', left: '10px', top: '50%', transform: 'translateY(-50%)',
              color: 'var(--color-text-secondary)', pointerEvents: 'none',
            }} />
            <input
              type="email" value={email} onChange={(e) => setEmail(e.target.value)} required
              style={{
                width: '100%', height: 'var(--field-height)', padding: '0 0.6rem 0 2rem',
                background: 'rgba(255,255,255,0.03)', border: '1px solid var(--color-border)',
                borderRadius: '8px', color: 'var(--color-text-primary)', fontSize: 'var(--type-body)',
                fontFamily: 'var(--font-body)', outline: 'none', boxSizing: 'border-box',
              }}
            />
          </div>
        </div>
        <button type="submit" disabled={loading} style={{
          width: '100%', height: 40,
          background: loading ? 'var(--accent-30)' : 'var(--color-accent)',
          border: 'none', borderRadius: '8px', color: 'var(--bg-color)', fontSize: 'var(--type-body)',
          fontWeight: 600, cursor: loading ? 'not-allowed' : 'pointer',
          fontFamily: 'var(--font-body)', marginTop: '0.5rem',
        }}>
          {loading ? 'Sending...' : 'Send Reset Code'}
        </button>
      </form>
      <div style={{ marginTop: '1.5rem', textAlign: 'center' }}>
        <Link to="/login" style={{
          color: 'var(--color-text-secondary)', textDecoration: 'none', fontSize: 'var(--type-sm)',
          display: 'inline-flex', alignItems: 'center', gap: '0.3rem',
        }}>
          <ArrowLeft size={12} /> Back to Sign In
        </Link>
      </div>
    </AuthLayout>
  )
}
