import { useEffect, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { Check, X } from 'lucide-react'
import { verifyEmail } from '../../services/authApi'
import AuthLayout from '../../components/ui/AuthLayout'

export default function VerifyEmailPage() {
  const [searchParams] = useSearchParams()
  const [status, setStatus] = useState('loading')
  const [error, setError] = useState('')

  useEffect(() => {
    const token = searchParams.get('token')
    const otp = searchParams.get('otp')
    if (!token && !otp) {
      setStatus('error')
      setError('No verification token or OTP provided.')
      return
    }
    verifyEmail(token ? { token } : { otp })
      .then(() => setStatus('success'))
      .catch((err) => {
        setStatus('error')
        setError(err.message)
      })
  }, [searchParams])

  if (status === 'loading') {
    return (
      <AuthLayout title="Verifying Email" subtitle="Please wait...">
        <div style={{
          display: 'flex', justifyContent: 'center', padding: '2rem',
        }}>
          <div style={{
            width: '24px', height: '24px', border: '2px solid var(--color-border)',
            borderTop: '2px solid var(--color-accent)', borderRadius: '50%',
            animation: 'spin 0.8s linear infinite',
          }} />
        </div>
      </AuthLayout>
    )
  }

  if (status === 'success') {
    return (
      <AuthLayout title="Email Verified" subtitle="Your account is now active">
        <div style={{
          display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '1rem', padding: '1rem 0',
        }}>
          <div style={{
            width: '48px', height: '48px', borderRadius: '50%',
            background: 'var(--accent-10)', display: 'flex', alignItems: 'center', justifyContent: 'center',
          }}>
            <Check size={24} color="var(--color-accent)" />
          </div>
          <Link to="/login?verified=1" style={{
            color: 'var(--color-accent-blue)', textDecoration: 'none', fontSize: 'var(--type-body)', fontWeight: 500,
          }}>Go to Sign In</Link>
        </div>
      </AuthLayout>
    )
  }

  return (
    <AuthLayout title="Verification Failed" error={error}>
      <div style={{
        display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '1rem', padding: '1rem 0',
      }}>
        <div style={{
          width: '48px', height: '48px', borderRadius: '50%',
          background: 'rgba(232,145,145,0.10)', display: 'flex', alignItems: 'center', justifyContent: 'center',
        }}>
          <X size={24} color="var(--color-negative)" />
        </div>
        <Link to="/login" style={{
          color: 'var(--color-accent-blue)', textDecoration: 'none', fontSize: 'var(--type-body)', fontWeight: 500,
        }}>Back to Sign In</Link>
      </div>
    </AuthLayout>
  )
}
