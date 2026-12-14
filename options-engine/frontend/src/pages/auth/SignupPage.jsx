import { useState, useRef, useMemo } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { Mail, Lock, Eye, EyeOff, Check, X } from 'lucide-react'
import { signup as signupApi, verifyEmail, resendVerification } from '../../services/authApi'
import AuthLayout from '../../components/ui/AuthLayout'

// Mirrors scripts/server/auth.py::validate_password exactly -- keep these
// two in sync if the backend rule set ever changes.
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

export default function SignupPage() {
  const navigate = useNavigate()
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [confirmPassword, setConfirmPassword] = useState('')
  const [showPassword, setShowPassword] = useState(false)
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)
  const [step, setStep] = useState('form') // form | verify | done
  const [verifyLoading, setVerifyLoading] = useState(false)
  const [verifyError, setVerifyError] = useState('')
  const [userId, setUserId] = useState('')
  const otpRefs = useRef([])

  const passwordValid = PASSWORD_RULES.every(r => r.test(password))

  const handleSubmit = async (e) => {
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
      const res = await signupApi({ email, password })
      setUserId(res.user_id)
      setStep('verify')
    } catch (err) {
      setError(err.message)
    } finally {
      setLoading(false)
    }
  }

  const handleOtpChange = (i, value) => {
    if (value && !/^\d$/.test(value)) return
    otpRefs.current[i].value = value
    if (value && i < 5) otpRefs.current[i + 1]?.focus()
  }

  const handleOtpKeyDown = (i, e) => {
    if (e.key === 'Backspace' && !otpRefs.current[i].value && i > 0) otpRefs.current[i - 1]?.focus()
  }

  const getOtp = () => otpRefs.current.map((ref) => ref?.value || '').join('')

  const handleVerify = async () => {
    const otp = getOtp()
    if (otp.length !== 6) {
      setVerifyError('Please enter the complete 6-digit code')
      return
    }
    setVerifyLoading(true)
    setVerifyError('')
    try {
      await verifyEmail({ otp })
      setStep('done')
      setTimeout(() => navigate('/login?verified=1'), 2000)
    } catch (err) {
      setVerifyError(err.message || 'Invalid verification code')
    } finally {
      setVerifyLoading(false)
    }
  }

  const handleResend = async () => {
    try {
      await resendVerification({ email })
      setVerifyError('')
      otpRefs.current.forEach((ref) => { if (ref) ref.value = '' })
      if (otpRefs.current[0]) otpRefs.current[0].focus()
    } catch {
      setVerifyError('Failed to resend code. Try again.')
    }
  }

  if (step === 'done') {
    return (
      <AuthLayout title="Email Verified" subtitle="">
        <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '1rem', padding: '1rem 0' }}>
          <div style={{ width: '48px', height: '48px', borderRadius: '50%', background: 'var(--accent-10)', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
            <Check size={24} color="var(--color-accent)" />
          </div>
          <p style={{ fontSize: 'var(--type-body)', color: 'var(--color-text-primary)', textAlign: 'center' }}>
            Email verified successfully!
          </p>
          <p style={{ fontSize: 'var(--type-sm)', color: 'var(--color-text-secondary)', textAlign: 'center' }}>
            Redirecting to sign in...
          </p>
        </div>
      </AuthLayout>
    )
  }

  if (step === 'verify') {
    return (
      <AuthLayout title="Verify Your Email" subtitle={`Enter the 6-digit code sent to ${email}`} error={verifyError}>
        <div style={{ display: 'flex', flexDirection: 'column', gap: '1.5rem', alignItems: 'center', padding: '0.5rem 0' }}>
          <div style={{ display: 'flex', gap: '0.5rem', justifyContent: 'center' }}>
            {[...Array(6)].map((_, i) => (
              <input
                key={i}
                ref={(el) => { otpRefs.current[i] = el }}
                type="text"
                maxLength={1}
                autoFocus={i === 0}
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
          <button onClick={handleVerify} disabled={verifyLoading} style={{
            width: '100%', height: 40,
            background: verifyLoading ? 'var(--accent-30)' : 'var(--color-accent)',
            border: 'none', borderRadius: '8px', color: 'var(--bg-color)', fontSize: 'var(--type-body)',
            fontWeight: 600, cursor: verifyLoading ? 'not-allowed' : 'pointer',
            fontFamily: 'var(--font-body)',
          }}>
            {verifyLoading ? 'Verifying...' : 'Verify Code'}
          </button>
          <button onClick={handleResend} style={{
            background: 'none', border: 'none', cursor: 'pointer',
            color: 'var(--color-text-secondary)', fontSize: 'var(--type-sm)',
            fontFamily: 'var(--font-body)', textDecoration: 'underline',
          }}>
            Resend code
          </button>
        </div>
      </AuthLayout>
    )
  }

  return (
    <AuthLayout title="Create Account" subtitle="Register for institutional access" error={error}>
      <form onSubmit={handleSubmit} style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
        <div>
          <label style={{ display: 'block', fontSize: 'var(--type-label)', color: 'var(--color-text-secondary)', marginBottom: '0.35rem', textTransform: 'uppercase', letterSpacing: '0.05em' }}>Email</label>
          <div style={{ position: 'relative' }}>
            <Mail size={14} style={{ position: 'absolute', left: '10px', top: '50%', transform: 'translateY(-50%)', color: 'var(--color-text-secondary)', pointerEvents: 'none' }} />
            <input aria-label="Email" type="email" value={email} onChange={(e) => setEmail(e.target.value)} required
              style={{ width: '100%', height: 'var(--field-height)', padding: '0 0.6rem 0 2rem', background: 'rgba(255,255,255,0.03)', border: '1px solid var(--color-border)', borderRadius: '8px', color: 'var(--color-text-primary)', fontSize: 'var(--type-body)', fontFamily: 'var(--font-body)', outline: 'none', boxSizing: 'border-box' }}
            />
          </div>
        </div>
        <div>
          <label style={{ display: 'block', fontSize: 'var(--type-label)', color: 'var(--color-text-secondary)', marginBottom: '0.35rem', textTransform: 'uppercase', letterSpacing: '0.05em' }}>Password</label>
          <div style={{ position: 'relative' }}>
            <Lock size={14} style={{ position: 'absolute', left: '10px', top: '50%', transform: 'translateY(-50%)', color: 'var(--color-text-secondary)', pointerEvents: 'none' }} />
            <input aria-label="Password" type={showPassword ? 'text' : 'password'} value={password} onChange={(e) => setPassword(e.target.value)} required minLength={12}
              style={{ width: '100%', height: 'var(--field-height)', padding: `0 ${password.length > 0 ? '3.4rem' : '2rem'}`, background: 'rgba(255,255,255,0.03)', border: `1px solid ${password.length > 0 ? (passwordValid ? 'var(--color-accent)' : 'var(--color-border)') : 'var(--color-border)'}`, borderRadius: '8px', color: 'var(--color-text-primary)', fontSize: 'var(--type-body)', fontFamily: 'var(--font-body)', outline: 'none', boxSizing: 'border-box', transition: 'border-color 0.15s' }}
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
            <button type="button" aria-label={showPassword ? 'Hide password' : 'Show password'} onClick={() => setShowPassword(!showPassword)} style={{ position: 'absolute', right: '8px', top: '50%', transform: 'translateY(-50%)', background: 'none', border: 'none', cursor: 'pointer', minHeight: 28, minWidth: 28, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', color: 'var(--color-text-secondary)', padding: '4px' }}>
              {showPassword ? <EyeOff size={14} /> : <Eye size={14} />}
            </button>
          </div>
          <PasswordRequirements password={password} />
        </div>
        <div>
          <label style={{ display: 'block', fontSize: 'var(--type-label)', color: 'var(--color-text-secondary)', marginBottom: '0.35rem', textTransform: 'uppercase', letterSpacing: '0.05em' }}>Confirm Password</label>
          <div style={{ position: 'relative' }}>
            <Lock size={14} style={{ position: 'absolute', left: '10px', top: '50%', transform: 'translateY(-50%)', color: 'var(--color-text-secondary)', pointerEvents: 'none' }} />
            <input aria-label="Confirm password" type={showPassword ? 'text' : 'password'} value={confirmPassword} onChange={(e) => setConfirmPassword(e.target.value)} required minLength={12}
              style={{ width: '100%', height: 'var(--field-height)', padding: `0 ${confirmPassword.length > 0 ? '2.2rem' : '2rem'}`, background: 'rgba(255,255,255,0.03)', border: `1px solid ${confirmPassword.length > 0 ? (confirmPassword === password ? 'var(--color-accent)' : 'var(--color-border)') : 'var(--color-border)'}`, borderRadius: '8px', color: 'var(--color-text-primary)', fontSize: 'var(--type-body)', fontFamily: 'var(--font-body)', outline: 'none', boxSizing: 'border-box', transition: 'border-color 0.15s' }}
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
          {loading ? 'Creating account...' : 'Create Account'}
        </button>
      </form>
      <div style={{ marginTop: '1.5rem', textAlign: 'center', fontSize: 'var(--type-sm)', color: 'var(--color-text-secondary)' }}>
        Already have an account?{' '}
        <Link to="/login" style={{ color: 'var(--color-accent-blue)', textDecoration: 'none' }}>Sign in</Link>
      </div>
    </AuthLayout>
  )
}
