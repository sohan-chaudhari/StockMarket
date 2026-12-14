import React from 'react'

/**
 * Badge — one pill, a fixed set of semantic variants (CP-03).
 *
 * The audit's A-07: callers passed arbitrary `color`/`bg` inline, so badge
 * colours drifted per call site and no contrast could be verified. The variant
 * palette below is the reference's, expressed with this project's tokens:
 *
 *   green   gain / bullish / success
 *   red     loss / bearish / destructive
 *   blue    informational (accent-light text so it clears AA)
 *   amber   caution / pending
 *   purple  categorical tier
 *   default neutral
 *
 * `color`/`bg` are still accepted for the handful of legacy call sites that must
 * keep a bespoke hue; new code should pass `variant`.
 */
const VARIANTS = {
  green: { color: 'var(--signal-bullish)', bg: 'rgba(92,214,138,0.12)', border: 'rgba(92,214,138,0.28)' },
  red: { color: 'var(--signal-bearish)', bg: 'rgba(232,145,145,0.12)', border: 'rgba(232,145,145,0.28)' },
  blue: { color: 'var(--color-accent-blue)', bg: 'rgba(74,127,179,0.14)', border: 'rgba(74,127,179,0.32)' },
  amber: { color: 'var(--color-warning)', bg: 'rgba(201,180,115,0.12)', border: 'rgba(201,180,115,0.28)' },
  purple: { color: '#AEC0D8', bg: 'rgba(143,166,196,0.12)', border: 'rgba(143,166,196,0.28)' },
  default: { color: 'var(--text-secondary)', bg: 'rgba(176,186,201,0.08)', border: 'rgba(176,186,201,0.16)' },
}

export function Badge({ children, variant, color, bg, size = 'sm', style, ...props }) {
  const v = VARIANTS[variant] || null
  return (
    <span
      className="badge"
      style={{
        display: 'inline-flex', alignItems: 'center', gap: '0.25rem',
        padding: size === 'md' ? '0.2rem 0.6rem' : '0.15rem 0.5rem',
        borderRadius: '4px',
        fontSize: size === 'md' ? '0.75rem' : '0.7rem',
        fontWeight: 600,
        whiteSpace: 'nowrap',
        color: color || (v ? v.color : 'var(--text-secondary)'),
        background: bg || (v ? v.bg : VARIANTS.default.bg),
        border: `1px solid ${v ? v.border : 'transparent'}`,
        ...style,
      }}
      {...props}
    >
      {children}
    </span>
  )
}

export default Badge
