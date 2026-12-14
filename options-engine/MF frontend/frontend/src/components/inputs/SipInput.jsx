import { useEffect, useRef, useState } from 'react'
import { formatIndian, formatINRWords } from '../../lib/format'

/**
 * SIP input: live thousands-grouping (25,000) plus a plain-language reading
 * below the field ("Twenty Five Thousand Rupees"). Emits the number in rupees.
 */
export default function SipInput({
  value,
  onChange,
  placeholder = '10,000',
  disabled = false,
  id,
  className = '',
}) {
  const [text, setText] = useState(() =>
    value === '' || value === null || value === undefined ? '' : formatIndian(value),
  )
  const lastEmitted = useRef(value ?? null)

  useEffect(() => {
    if (value === lastEmitted.current) return
    lastEmitted.current = value ?? null
    setText(value === '' || value === null || value === undefined ? '' : formatIndian(value))
  }, [value])

  const emit = (raw) => {
    const digits = String(raw).replace(/[^0-9]/g, '')
    const num = digits ? parseInt(digits, 10) : null
    setText(num != null ? formatIndian(num) : '')
    lastEmitted.current = num
    onChange?.(num)
  }

  const num = Number.isFinite(Number(value)) ? Number(value) : null

  return (
    <div className={className}>
      <input
        id={id}
        type="text"
        inputMode="numeric"
        className="input-glass"
        value={text}
        placeholder={placeholder}
        disabled={disabled}
        onChange={(e) => emit(e.target.value)}
        aria-describedby={id ? `${id}-hint` : undefined}
      />
      <div id={id ? `${id}-hint` : undefined} className="amount-input__hint" aria-live="polite">
        {num != null ? formatINRWords(num) : ''}
      </div>
    </div>
  )
}
