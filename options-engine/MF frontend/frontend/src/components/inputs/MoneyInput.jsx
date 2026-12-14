import { useEffect, useState } from 'react'
import { formatIndian, formatINRWords, groupIndian } from '../../lib/format'

/**
 * A numeric field with Indian comma grouping and the amount spelled out underneath.
 *
 * The repo already had `AmountInput`, but it carries a ₹/L/Cr unit switcher that does not suit
 * every context (a holding's purchase NAV is not something you would enter in lakhs). This is the
 * plain version: grouped digits, a rupee amount, and the words.
 *
 * Why words matter: "2500000" and "250000" are one keystroke apart and read almost identically.
 * "Twenty-five lakh" does not. On a financial form that is the difference between a typo and a
 * wrong holding.
 *
 * The field stays a text input, not `type="number"` - a number input cannot hold "25,00,000", so
 * grouping would be impossible.
 */
export default function MoneyInput({
  id,
  value,
  onChange,
  placeholder = 'e.g. 25,00,000',
  showWords = true,
  suffix,
  className = '',
  style,
  ...rest
}) {
  const [text, setText] = useState(() => groupIndian(value))

  // Follow the value when it changes from outside (a reset, or an edit loading a row), but never
  // fight the user mid-typing: only reformat when the incoming value differs from what is typed.
  useEffect(() => {
    const incoming = groupIndian(value)
    setText((current) => (groupIndian(current) === incoming ? current : incoming))
  }, [value])

  const num = Number(String(text).replace(/,/g, ''))
  const valid = text !== '' && Number.isFinite(num)

  function handle(e) {
    const next = groupIndian(e.target.value)
    setText(next)
    // Emit the unformatted number so callers store a plain value, not a display string.
    onChange?.(next.replace(/,/g, ''))
  }

  return (
    <div className={className}>
      <input
        id={id}
        type="text"
        inputMode="decimal"
        value={text}
        onChange={handle}
        placeholder={placeholder}
        aria-describedby={id && showWords ? `${id}-words` : undefined}
        className="w-full rounded-md border border-[rgba(148,163,184,0.18)] bg-[#0B0F14] px-3 py-2
                   font-mono text-[0.85rem] tabular-nums text-[#E5E7EB] outline-none
                   transition-colors focus:border-[#4A7FB3]"
        style={style}
        {...rest}
      />
      {showWords && (
        <p
          id={id ? `${id}-words` : undefined}
          aria-live="polite"
          className="mt-1 text-[0.75rem] text-[#8A9CB5]"
        >
          {valid
            ? <>₹{formatIndian(num)}{suffix ? ` ${suffix}` : ''}{formatINRWords(num) ? ` · ${formatINRWords(num)}` : ''}</>
            : '\u00A0'}
        </p>
      )}
    </div>
  )
}
