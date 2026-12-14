import { useEffect, useRef } from 'react'

/**
 * Six-box one-time-code input.
 *
 * Ported from the reference's `SignupPage` (`otpRefs`), which got this right:
 *
 *   * digits only — a non-digit is rejected rather than silently accepted
 *   * **auto-advance** on entry
 *   * **backspace walks back** to the previous box when the current one is empty
 *   * **paste fills all six** — the single most common way anyone enters a code, and the thing a
 *     single text field handles badly
 *
 * It also sets `autoComplete="one-time-code"`, so iOS and Android offer the code straight from the
 * notification rather than making the user switch apps.
 *
 * Uncontrolled on purpose: the boxes hold their own values and the parent reads the joined code on
 * submit. Re-rendering six inputs on every keystroke is how OTP fields get focus bugs.
 */
export default function OtpInput({
  length = 6,
  onComplete,
  disabled = false,
  autoFocus = true,
  clearSignal = 0,
}) {
  const refs = useRef([])

  useEffect(() => {
    refs.current = refs.current.slice(0, length)
    if (autoFocus) refs.current[0]?.focus()
  }, [length, autoFocus])

  // The parent bumps `clearSignal` to wipe the boxes (e.g. after a resend).
  useEffect(() => {
    if (clearSignal > 0) {
      refs.current.forEach((r) => { if (r) r.value = '' })
      refs.current[0]?.focus()
    }
  }, [clearSignal])

  const read = () => refs.current.map((r) => r?.value || '').join('')

  function setAt(i, value) {
    const el = refs.current[i]
    if (!el) return
    el.value = value
  }

  function handleChange(i, raw) {
    const digits = String(raw).replace(/\D/g, '')
    if (!digits) { setAt(i, ''); return }

    // Pasting or a fast typist can deliver several characters at once. Spread them across the
    // remaining boxes instead of keeping only the first.
    if (digits.length > 1) {
      const chars = digits.slice(0, length - i).split('')
      chars.forEach((ch, k) => setAt(i + k, ch))
      const next = Math.min(i + chars.length, length - 1)
      refs.current[next]?.focus()
    } else {
      setAt(i, digits)
      if (i < length - 1) refs.current[i + 1]?.focus()
    }

    const code = read()
    if (code.length === length && onComplete) onComplete(code)
  }

  function handleKeyDown(i, e) {
    if (e.key === 'Backspace') {
      if (refs.current[i]?.value) {
        setAt(i, '')
      } else if (i > 0) {
        setAt(i - 1, '')
        refs.current[i - 1]?.focus()
      }
      e.preventDefault()
    } else if (e.key === 'ArrowLeft' && i > 0) {
      refs.current[i - 1]?.focus()
      e.preventDefault()
    } else if (e.key === 'ArrowRight' && i < length - 1) {
      refs.current[i + 1]?.focus()
      e.preventDefault()
    }
  }

  function handlePaste(e) {
    const text = (e.clipboardData?.getData('text') || '').replace(/\D/g, '')
    if (!text) return
    e.preventDefault()
    const chars = text.slice(0, length).split('')
    chars.forEach((ch, k) => setAt(k, ch))
    const next = Math.min(chars.length, length - 1)
    refs.current[next]?.focus()
    const code = read()
    if (code.length === length && onComplete) onComplete(code)
  }

  return (
    <div className="flex gap-2" role="group" aria-label="Verification code">
      {Array.from({ length }).map((_, i) => (
        <input
          key={i}
          ref={(el) => { refs.current[i] = el }}
          type="text"
          inputMode="numeric"
          autoComplete={i === 0 ? 'one-time-code' : 'off'}
          maxLength={1}
          disabled={disabled}
          aria-label={`Digit ${i + 1} of ${length}`}
          onChange={(e) => handleChange(i, e.target.value)}
          onKeyDown={(e) => handleKeyDown(i, e)}
          onPaste={handlePaste}
          onFocus={(e) => e.target.select()}
          className="h-14 w-full min-w-0 rounded-lg border border-[rgba(148,163,184,0.18)] bg-[#0B0F14]
                     text-center font-mono text-[1.35rem] font-semibold text-[#E5E7EB]
                     outline-none transition-colors
                     focus:border-[#4A7FB3] focus:bg-[rgba(74,127,179,0.06)]
                     disabled:opacity-50"
        />
      ))}
    </div>
  )
}
