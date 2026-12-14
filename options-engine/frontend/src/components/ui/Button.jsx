import React from 'react'

/**
 * Button — one control shape (CP-02).
 *
 * The audit's U-06/IS-01: buttons were inline styles at a dozen sizes and colours,
 * each with its own hover/disabled handling, so the same role rendered differently
 * in two panels. This primitive defines four variants against the tokens:
 *
 *   primary  accent-tinted, accent-light text  (the affirmative action)
 *   danger   salmon-tinted                      (destructive action)
 *   ghost    transparent + border               (secondary/cancel)
 *   subtle   transparent, no border             (inline/icon actions)
 *
 * Sizes: `sm` 28px, `md` 34px, `icon` 28×28. Disabled is a single opacity, not a
 * per-call-site decision.
 *
 *   <Button variant="danger" onClick={remove}>Delete</Button>
 */
const VARIANTS = {
  primary: {
    background: 'rgba(74,127,179,0.16)',
    border: '1px solid rgba(74,127,179,0.42)',
    color: 'var(--color-accent-blue)',
  },
  danger: {
    background: 'rgba(232,145,145,0.14)',
    border: '1px solid rgba(232,145,145,0.42)',
    color: 'var(--signal-bearish)',
  },
  ghost: {
    background: 'transparent',
    border: '1px solid var(--color-border)',
    color: 'var(--text-secondary)',
  },
  subtle: {
    background: 'transparent',
    border: '1px solid transparent',
    color: 'var(--text-muted)',
  },
}

// Heights measured from the served reference (capture_reference.mjs): its buttons
// are 32px with an 8px radius. Our `sm` was 28px — a 4px miss that made every control
// row read slightly tighter than the reference it is meant to match.
const SIZES = {
  sm: { padding: '0 0.7rem', fontSize: 'var(--type-sm)', minHeight: 32 },
  md: { padding: '0 0.95rem', fontSize: 'var(--type-body)', minHeight: 36 },
  icon: { padding: 0, fontSize: 'var(--type-sm)', minHeight: 32, minWidth: 32 },
}

export function Button({
  children,
  variant = 'ghost',
  size = 'sm',
  disabled = false,
  type = 'button',
  style,
  ...props
}) {
  const v = VARIANTS[variant] || VARIANTS.ghost
  const s = SIZES[size] || SIZES.sm
  return (
    <button
      type={type}
      disabled={disabled}
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
        gap: '0.35rem',
        borderRadius: 'var(--radius-sm)',
        fontFamily: 'var(--font-mono)',
        fontWeight: 600,
        lineHeight: 1,
        cursor: disabled ? 'not-allowed' : 'pointer',
        opacity: disabled ? 0.45 : 1,
        transition: 'background 0.15s ease, border-color 0.15s ease, color 0.15s ease',
        ...s,
        ...v,
        ...style,
      }}
      {...props}
    >
      {children}
    </button>
  )
}

export default Button
