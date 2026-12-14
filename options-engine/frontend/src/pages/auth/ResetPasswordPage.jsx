import { useRef, useState, useEffect, useMemo } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { Lock, Eye, EyeOff, ArrowLeft, Check, X } from 'lucide-react'
import { verifyResetOtp, resetPassword } from '../../services/authApi'
import AuthLayout from '../../components/ui/AuthLayout'

// Mirrors scripts/server/auth.py::validate_password exactly -- keep these
// two in sync if the backend rule set ever changes. Same rules/component
// pattern as SignupPage.jsx.
const PASSWORD_RULES = [
  { key: 'length', label: 'At least 12 characters', test: (p) => p.length >= 12 },
  { key: 'upper', label: 'One uppercase letter', test: (p) => /[A-Z]/.test(p) },
  { key: 'lower', label: 'One lowercase letter', test: (p) => /[a-z]/.test(p) },
  { key: 'digit', label: 'One number', test: (p) => /[0-9]/.test(p) },
  { key: 'special', label: 'One special character', test: (p) => /[!@#$%^&*(),.?":{}|<>]/.test(p) },
]

function PasswordRequirements({ password }) {
  const results = useMemo(() => PASSWORD_RULES.map(r => ({ ...r, met: r.test(password) })), [password])
  const allMet = results.every(r => r.met)
  return (
    <div style={{ marginTop: '0.45rem', display: 'flex', flexDirection: 'column', gap: '0.25rem' }}>
      {results.map(r => (
        <div key={r.key} style={{ display: 'flex', alignItems: 'center', gap: '0.4rem' }}>
          <span style={{
            display: 'flex', alignItems: 'center', justifyContent: 'center',
            width: '14px', height: '14px', borderRadius: '50%', flexShrink: 0,
            background: r.met ? 'var(--accent-18)' : 'rgba(255,255,255,0.05)',
            border: `1px solid ${r.met ? 'var(--color-accent)' : 'var(--color-border)'}`,
            transition: 'background 0.15s, border-color 0.15s',
          }}>
            {r.met
              ? <Check size={9} color="var(--color-accent)" strokeWidth={3} />
              : <X size={8} color="var(--color-text-secondary)" strokeWidth={2.5} />}
          </span>
          <span style={{
            fontSize: 'var(--type-label)', fontFamily: 'var(--font-body)',
            color: r.met ? 'var(--color-text-primary)' : 'var(--color-text-secondary)',
          }}>
            {r.label}
          </span>
        </div>
      ))}
      {password.length > 0 && (
        <div style={{
          display: 'flex', alignItems: 'center', gap: '0.4rem', marginTop: '0.15rem',
          fontSize: 'var(--type-label)', fontWeight: 600, fontFamily: 'var(--font-body)',
          color: allMet ? 'var(--color-accent)' : 'var(--color-text-secondary)',
        }}>
          {allMet ? <Check size={11} strokeWidth={3} /> : null}
          {allMet ? 'Password meets all requirements' : 'Password does not meet all requirements yet'}
        </div>
      )}
    </div>
  )
}

export default function ResetPasswordPage() {
  const navigate = useNavigate()
  const email = sessionStorage.getItem('reset_email') || ''
  const [step, setStep] = useState(1)
  const [otp, setOtp] = useState(Array(6).fill(''))
  const [password, setPassword] = useState('')
  const [confirmPassword, setConfirmPassword] = useState('')
  const [showPassword, setShowPassword] = useState(false)
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)
  const [success, setSuccess] = useState(false)
  const [verified, setVerified] = useState(false)
  const otpRefs = useRef([])

  useEffect(() => {
    if (!email) navigate('/forgot-password', { replace: true })
  }, [email, navigate])

  useEffect(() => {
    if (verified) {
      const t = setTimeout(() => setStep(2), 1200)
      return () => clearTimeout(t)
    }
  }, [verified])

  useEffect(() => {
    if (success) {
      const t = setTimeout(() => {
        sessionStorage.removeItem('reset_email')
        navigate('/login', { replace: true, state: { resetSuccess: true } })
      }, 1500)
      return () => clearTimeout(t)
    }
  }, [success, navigate])

  const handleOtpChange = (i, value) => {
    if (value && !/^\d$/.test(value)) return
    const next = [...otp]
    next[i] = value
    setOtp(next)
    if (value && i < 5) otpRefs.current[i + 1]?.focus()
  }

  const handleOtpKeyDown = (i, e) => {
    if (e.key === 'Backspace' && !otp[i] && i > 0) otpRefs.current[i - 1]?.focus()
  }

  const getOtp = () => otp.join('')

  const handleVerifyOtp = async () => {
    setError('')
    const code = getOtp()
    if (code.length !== 6) {
      setError('Please enter the complete 6-digit reset code')
      return
    }
    setLoading(true)
    try {
      const res = await verifyResetOtp({ email, otp: code })
      if (res.valid) {
        setVerified(true)
      } else {
        setError('Invalid or expired reset code')
      }
    } catch (err) {
      setError(err.message)
    } finally {
      setLoading(false)
    }
  }

  const passwordValid = PASSWORD_RULES.every(r => r.test(password))

  const handleResetPassword = async (e) => {
    e.preventDefault()
    setError('')
    if (!passwordValid) {
      setError('Password does not meet all requirements')
      return
    }
    if (password !== confirmPassword) {
      setError('Passwords do not match')
      return
    }
    setLoading(true)
    try {
      await resetPassword({ email, otp: getOtp(), new_password: password, confirm_password: confirmPassword })
      setSuccess(true)
    } catch (err) {
      setError(err.message)
    } finally {
      setLoading(false)
    }
  }

  if (!email) return null

  if (verified && step === 1) {
    return (
      <AuthLayout title="Code Verified" subtitle="">
        <div style={{
          display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '1rem',
          padding: '2rem 0',
        }}>
          <div style={{
            width: '64px', height: '64px', borderRadius: '50%',
            background: 'var(--accent-15)',
            display: 'flex', alignItems: 'center', justifyContent: 'center',
            animation: 'tickPop 0.35s cubic-bezier(0.175, 0.885, 0.32, 1.275)',
          }}>
            <Check size={32} color="var(--color-accent)" strokeWidth={3} />
          </div>
          <p style={{ color: 'var(--color-accent-blue)', fontWeight: 600, fontSize: 'var(--type-body)' }}>
            Code Verified!
          </p>
        </div>
        <style>{`
          @keyframes tickPop {
            from { transform: scale(0); opacity: 0; }
            to { transform: scale(1); opacity: 1; }
          }
        `}</style>
      </AuthLayout>
    )
  }

  if (success) {
    return (
      <AuthLayout title="Password Reset" subtitle="Redirecting to sign in...">
        <div style={{
          display: 'flex', justifyContent: 'center', padding: '1rem',
        }}>
          <p style={{ fontSize: 'var(--type-sm)', color: 'var(--color-text-secondary)' }}>
            Your password has been updated successfully.
          </p>
        </div>
      </AuthLayout>
    )
  }

  if (step === 1) {
    return (
      <AuthLayout title="Verify Reset Code" subtitle={`Enter the 6-digit code sent to ${email}`} error={error}>
        <div style={{ display: 'flex', flexDirection: 'column', gap: '1.5rem', alignItems: 'center', padding: '0.5rem 0' }}>
          <div style={{ display: 'flex', gap: '0.5rem', justifyContent: 'center' }}>
            {[...Array(6)].map((_, i) => (
              <input
                key={i}
                ref={(el) => { otpRefs.current[i] = el }}
                type="text"
                maxLength={1}
                autoFocus={i === 0}
                inputMode="numeric"
                onChange={(e) => handleOtpChange(i, e.target.value)}
                onKeyDown={(e) => handleOtpKeyDown(i, e)}
                style={{
                  width: '2.5rem', height: '3rem', textAlign: 'center', fontSize: '1.2rem', fontWeight: 600,
                  background: 'rgba(255,255,255,0.03)', border: '1px solid var(--color-border)',
                  borderRadius: '8px', color: 'var(--color-text-primary)', fontFamily: 'monospace',
                  outline: 'none', boxSizing: 'border-box', caretColor: 'var(--color-accent)',
                }}
              />
            ))}
          </div>
          <button onClick={handleVerifyOtp} disabled={loading} style={{
            width: '100%', height: 40,
            background: loading ? 'var(--accent-30)' : 'var(--color-accent)',
            border: 'none', borderRadius: '8px', color: 'var(--bg-color)', fontSize: 'var(--type-body)',
            fontWeight: 600, cursor: loading ? 'not-allowed' : 'pointer',
            fontFamily: 'var(--font-body)',
          }}>
            {loading ? 'Verifying...' : 'Verify Code'}
          </button>
        </div>
        <div style={{ marginTop: '1.5rem', textAlign: 'center' }}>
          <Link to="/forgot-password" style={{
            color: 'var(--color-text-secondary)', textDecoration: 'none', fontSize: 'var(--type-sm)',
            display: 'inline-flex', alignItems: 'center', gap: '0.3rem',
          }}>
            <ArrowLeft size={12} /> Request a new code
          </Link>
        </div>
      </AuthLayout>
    )
  }

  return (
    <AuthLayout title="Set New Password" subtitle="Enter your new password" error={error}>
      <p style={{ fontSize: 'var(--type-sm)', color: 'var(--color-text-secondary)', textAlign: 'center', marginBottom: '0.5rem' }}>
        Resetting for <strong style={{ color: 'var(--color-text-primary)' }}>{email}</strong>
      </p>
      <form onSubmit={handleResetPassword} style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
        <div>
          <label style={{
            display: 'block', fontSize: 'var(--type-label)', color: 'var(--color-text-secondary)',
            marginBottom: '0.35rem', textTransform: 'uppercase', letterSpacing: '0.05em',
          }}>New Password</label>
          <div style={{ position: 'relative' }}>
            <Lock size={14} style={{
              position: 'absolute', left: '10px', top: '50%', transform: 'translateY(-50%)',
              color: 'var(--color-text-secondary)', pointerEvents: 'none',
            }} />
            <input
              type={showPassword ? 'text' : 'password'} value={password}
              onChange={(e) => setPassword(e.target.value)} required minLength={12} autoFocus
              style={{
                width: '100%', padding: `0.6rem ${password.length > 0 ? '3.6rem' : '2rem'} 0.6rem 2rem`,
                background: 'rgba(255,255,255,0.03)', border: `1px solid ${password.length > 0 ? (passwordValid ? 'var(--color-accent)' : 'var(--color-border)') : 'var(--color-border)'}`,
                borderRadius: '8px', color: 'var(--color-text-primary)', fontSize: 'var(--type-body)',
                fontFamily: 'var(--font-body)', outline: 'none', boxSizing: 'border-box', transition: 'border-color 0.15s',
              }}
            />
            {password.length > 0 && passwordValid && (
              <span title="Password meets all requirements" style={{
                position: 'absolute', right: '32px', top: '50%', transform: 'translateY(-50%)',
                display: 'flex', alignItems: 'center', justifyContent: 'center',
                width: '16px', height: '16px', borderRadius: '50%',
                background: 'var(--accent-18)', color: 'var(--color-accent-blue)',
              }}>
                <Check size={10} strokeWidth={3} />
              </span>
            )}
            <button type="button" aria-label={showPassword ? 'Hide password' : 'Show password'} onClick={() => setShowPassword(!showPassword)} style={{
              position: 'absolute', right: '8px', top: '50%', transform: 'translateY(-50%)',
              background: 'none', border: 'none', cursor: 'pointer', minHeight: 28, minWidth: 28, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', color: 'var(--color-text-secondary)', padding: '4px',
            }}>
              {showPassword ? <EyeOff size={14} /> : <Eye size={14} />}
            </button>
          </div>
          <PasswordRequirements password={password} />
        </div>
        <div>
          <label style={{
            display: 'block', fontSize: 'var(--type-label)', color: 'var(--color-text-secondary)',
            marginBottom: '0.35rem', textTransform: 'uppercase', letterSpacing: '0.05em',
          }}>Confirm New Password</label>
          <div style={{ position: 'relative' }}>
            <Lock size={14} style={{
              position: 'absolute', left: '10px', top: '50%', transform: 'translateY(-50%)',
              color: 'var(--color-text-secondary)', pointerEvents: 'none',
            }} />
            <input
              type={showPassword ? 'text' : 'password'} value={confirmPassword}
              onChange={(e) => setConfirmPassword(e.target.value)} required minLength={12}
              style={{
                width: '100%', padding: `0.6rem ${confirmPassword.length > 0 ? '2.4rem' : '2rem'} 0.6rem 2rem`,
                background: 'rgba(255,255,255,0.03)', border: `1px solid ${confirmPassword.length > 0 ? (confirmPassword === password ? 'var(--color-accent)' : 'var(--color-border)') : 'var(--color-border)'}`,
                borderRadius: '8px', color: 'var(--color-text-primary)', fontSize: 'var(--type-body)',
                fontFamily: 'var(--font-body)', outline: 'none', boxSizing: 'border-box', transition: 'border-color 0.15s',
              }}
            />
            {confirmPassword.length > 0 && confirmPassword === password && (
              <span title="Passwords match" style={{
                position: 'absolute', right: '10px', top: '50%', transform: 'translateY(-50%)',
                display: 'flex', alignItems: 'center', justifyContent: 'center',
                width: '16px', height: '16px', borderRadius: '50%',
                background: 'var(--accent-18)', color: 'var(--color-accent-blue)',
              }}>
                <Check size={10} strokeWidth={3} />
              </span>
            )}
          </div>
          {confirmPassword.length > 0 && confirmPassword !== password && (
            <p style={{ fontSize: 'var(--type-micro)', color: 'var(--color-negative)', marginTop: '0.3rem' }}>Passwords do not match</p>
          )}
        </div>
        <button type="submit" disabled={loading || !passwordValid || password !== confirmPassword || !confirmPassword} style={{
          width: '100%', height: 40,
          background: (loading || !passwordValid || password !== confirmPassword || !confirmPassword) ? 'var(--accent-30)' : 'var(--color-accent)',
          border: 'none', borderRadius: '8px', color: 'var(--bg-color)', fontSize: 'var(--type-body)',
          fontWeight: 600, cursor: (loading || !passwordValid || password !== confirmPassword || !confirmPassword) ? 'not-allowed' : 'pointer',
          fontFamily: 'var(--font-body)', marginTop: '0.5rem',
        }}>
          {loading ? 'Resetting...' : 'Reset Password'}
        </button>
      </form>
      <div style={{ marginTop: '1.5rem', textAlign: 'center' }}>
        <Link to="/forgot-password" style={{
          color: 'var(--color-text-secondary)', textDecoration: 'none', fontSize: 'var(--type-sm)',
          display: 'inline-flex', alignItems: 'center', gap: '0.3rem',
        }}>
          <ArrowLeft size={12} /> Request a new code
        </Link>
      </div>
    </AuthLayout>
  )
}