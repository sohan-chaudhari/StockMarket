import { useEffect, useRef, useState } from 'react'
import { formatIndian, formatINRWords } from '../../lib/format'

const DEFAULT_UNITS = [
  { key: 'cr', label: 'Cr', mult: 10000000 },
  { key: 'l', label: 'L', mult: 100000 },
  { key: 'rs', label: '₹', mult: 1 },
]

const multOf = (key, units) => (units.find((u) => u.key === key) || units[0]).mult

function round2(n) {
  return Math.round(n * 100) / 100
}

function pickUnit(rupees) {
  const v = Number(rupees)
  if (!Number.isFinite(v) || v < 100000) return 'rs'
  if (v >= 10000000) return 'cr'
  return 'l'
}

/** Indian-group the typed text (5,00,000) and keep at most 2 decimals. */
function groupNumber(raw) {
  let cleaned = String(raw).replace(/[^0-9.]/g, '')
  const firstDot = cleaned.indexOf('.')
  if (firstDot !== -1) {
    cleaned = cleaned.slice(0, firstDot + 1) + cleaned.slice(firstDot + 1).replace(/\./g, '')
  }
  const [intPart, decPart] = cleaned.split('.')
  const grouped = intPart ? Number(intPart).toLocaleString('en-IN') : ''
  return decPart === undefined ? grouped : `${grouped}.${decPart.slice(0, 2)}`
}

function parseAmount(text) {
  let cleaned = String(text).replace(/[^0-9.]/g, '')
  const firstDot = cleaned.indexOf('.')
  if (firstDot !== -1) {
    cleaned = cleaned.slice(0, firstDot + 1) + cleaned.slice(firstDot + 1).replace(/\./g, '')
  }
  const n = parseFloat(cleaned)
  return Number.isFinite(n) ? n : null
}

/**
 * Money input with a Cr / L / ₹ unit selector (type "5" + pick "Cr") and live
 * Indian comma-grouping, matching the SIP input schema. Emits the amount in
 * **rupees** via `onChange`. Min/max are shown as a warning (never silently clamped).
 */
export default function AmountInput({
  value,
  onChange,
  min,
  max,
  placeholder = '',
  units = DEFAULT_UNITS,
  disabled = false,
  id,
  className = '',
}) {
  const initialUnit = pickUnit(value)
  const [unit, setUnit] = useState(initialUnit)
  const [text, setText] = useState(() =>
    value === '' || value === null || value === undefined
      ? ''
      : groupNumber(round2(Number(value) / multOf(initialUnit, units))),
  )
  const lastEmitted = useRef(value ?? null)

  useEffect(() => {
    if (value === lastEmitted.current) return
    lastEmitted.current = value ?? null
    if (value === '' || value === null || value === undefined) {
      setText('')
      return
    }
    const u = pickUnit(value)
    setUnit(u)
    setText(groupNumber(round2(Number(value) / multOf(u, units))))
  }, [value, units])

  const emit = (raw, u) => {
    const num = parseAmount(raw)
    setText(groupNumber(raw))
    const rupees = num != null ? Math.round(num * multOf(u, units)) : null
    lastEmitted.current = rupees
    onChange?.(rupees)
  }

  const switchUnit = (u) => {
    const current = parseAmount(text)
    setUnit(u)
    if (current != null) {
      setText(groupNumber(round2((current * multOf(unit, units)) / multOf(u, units))))
    }
  }

  const rupees = Number.isFinite(Number(value)) ? Number(value) : null
  const words = rupees != null ? formatINRWords(rupees) : ''
  const outOfRange = rupees != null && ((min != null && rupees < min) || (max != null && rupees > max))

  return (
    <div className={className}>
      <div className="amount-input">
        <input
          id={id}
          type="text"
          inputMode="decimal"
          className="input-glass amount-input__field"
          value={text}
          placeholder={placeholder}
          disabled={disabled}
          onChange={(e) => emit(e.target.value, unit)}
          aria-describedby={id ? `${id}-hint` : undefined}
        />
        <div className="amount-input__units" role="group" aria-label="Amount unit">
          {units.map((u) => (
            <button
              key={u.key}
              type="button"
              className={`amount-unit${u.key === unit ? ' amount-unit--active' : ''}`}
              aria-pressed={u.key === unit}
              disabled={disabled}
              onClick={() => switchUnit(u.key)}
            >
              {u.label}
            </button>
          ))}
        </div>
      </div>
      <div id={id ? `${id}-hint` : undefined} className="amount-input__hint" aria-live="polite">
        {rupees != null && <span>₹{formatIndian(rupees)}</span>}
        {words && <span className="amount-input__words"> · {words}</span>}
        {outOfRange && (
          <span className="amount-input__warn">
            {' · '}
            {min != null && rupees < min ? `Minimum ₹${formatIndian(min)}` : `Maximum ₹${formatIndian(max)}`}
          </span>
        )}
      </div>
    </div>
  )
}
