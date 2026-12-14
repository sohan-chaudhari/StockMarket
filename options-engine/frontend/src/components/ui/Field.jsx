import React, { useId } from 'react'

/**
 * Field — one form control shape (CP-08).
 *
 * The audit's CP-08: auth inputs rendered at 0.85rem, paper-trading inputs at 13px
 * and the nav search at 0.62rem, each with its own padding, border and focus
 * treatment, and none of them agreeing on height. The reference pins a single
 * `--field-height: 36px` and one icon padding (`--field-pad-icon`); this component
 * is that contract, with:
 *
 *  - one label style (uppercase micro, muted) wired to the input via `htmlFor`/`id`;
 *  - an optional leading icon and trailing slot (the password reveal);
 *  - `hint` and `error` lines that are announced (`aria-describedby`), the error
 *    line also setting `aria-invalid`;
 *  - a 36px height and 8px radius, matching `Button`'s `md` size so a field and the
 *    button beside it line up (the reference measured a 3.6px mismatch before it
 *    pinned the height).
 *
 *   <Field label="Email" type="email" icon={Mail} value={email} onChange={…} />
 *   <Field label="Password" type="password" error={err} hint="12+ characters" />
 */
export default function Field({
  label,
  type = 'text',
  value,
  onChange,
  icon: Icon,
  trailing,
  hint,
  error,
  id: idProp,
  required,
  disabled,
  autoComplete,
  placeholder,
  inputStyle,
  style,
  ...rest
}) {
  const autoId = useId()
  const id = idProp || `field-${autoId}`
  const hintId = hint ? `${id}-hint` : undefined
  const errorId = error ? `${id}-error` : undefined
  const describedBy = [errorId, hintId].filter(Boolean).join(' ') || undefined

  return (
    <div style={{ display: 'flex', flexDirection: 'column', ...style }}>
      {label ? (
        <label
          htmlFor={id}
          style={{
            display: 'block',
            fontSize: 'var(--type-micro)',
            color: 'var(--text-muted)',
            marginBottom: '0.3rem',
            textTransform: 'uppercase',
            letterSpacing: '0.05em',
            fontWeight: 500,
          }}
        >
          {label}
        </label>
      ) : null}

      <div style={{ position: 'relative', display: 'flex', alignItems: 'center' }}>
        {Icon ? (
          <Icon
            size={14}
            aria-hidden="true"
            style={{
              position: 'absolute',
              left: '0.65rem',
              color: 'var(--text-muted)',
              pointerEvents: 'none',
            }}
          />
        ) : null}
        <input
          id={id}
          type={type}
          value={value}
          onChange={onChange}
          required={required}
          disabled={disabled}
          autoComplete={autoComplete}
          placeholder={placeholder}
          aria-invalid={error ? 'true' : undefined}
          aria-describedby={describedBy}
          style={{
            width: '100%',
            height: 'var(--field-height)',
            padding: Icon ? '0 0.75rem 0 var(--field-pad-icon)' : '0 0.75rem',
            paddingRight: trailing ? '2.25rem' : undefined,
            background: 'rgba(255,255,255,0.03)',
            border: `1px solid ${error ? 'rgba(232,145,145,0.5)' : 'var(--color-border)'}`,
            borderRadius: 'var(--radius-sm)',
            color: 'var(--color-text-primary)',
            fontSize: 'var(--type-body)',
            fontFamily: 'var(--font-body)',
            outline: 'none',
            boxSizing: 'border-box',
            opacity: disabled ? 0.55 : 1,
            ...inputStyle,
          }}
          {...rest}
        />
        {trailing ? (
          <div style={{ position: 'absolute', right: '0.25rem', display: 'flex', alignItems: 'center', minHeight: 28 }}>
            {trailing}
          </div>
        ) : null}
      </div>

      {error ? (
        <div id={errorId} role="alert" style={{ marginTop: '0.3rem', fontSize: 'var(--type-micro)', color: 'var(--signal-bearish)' }}>
          {error}
        </div>
      ) : null}
      {hint ? (
        <div id={hintId} style={{ marginTop: '0.3rem', fontSize: 'var(--type-micro)', color: 'var(--text-muted)' }}>
          {hint}
        </div>
      ) : null}
    </div>
  )
}
