import React, { useId, useState } from 'react'

/**
 * MetricHelp — the glossary affordance for jargon (CP-09).
 *
 * The audit's U-07: terminology help was inconsistent — a handful of `title=`
 * attributes on some panels and nothing on others, so "IVP", "POP", "charm" and
 * "synthetic futures" were explained in exactly one place each, if at all.
 *
 * This renders a small focusable ⓘ next to a label. The definition is:
 *  - a real tooltip on hover/focus (not a `title=`, which cannot be styled,
 *    cannot be read on touch, and is invisible to most screen readers);
 *  - wired with `aria-describedby` so assistive tech reads it with the label;
 *  - dismissible with Escape, and it never traps focus.
 *
 *   <MetricHelp term="ivp">IV Percentile — where today's IV sits in the last
 *     year's range (0 = cheapest, 100 = most expensive).</MetricHelp>
 */
export default function MetricHelp({ term, children, side = 'top' }) {
  const [open, setOpen] = useState(false)
  const id = useId()

  return (
    <span style={{ position: 'relative', display: 'inline-flex', alignItems: 'center' }}>
      <button
        type="button"
        aria-label={`What is ${term}?`}
        aria-describedby={open ? id : undefined}
        aria-expanded={open}
        onMouseEnter={() => setOpen(true)}
        onMouseLeave={() => setOpen(false)}
        onFocus={() => setOpen(true)}
        onBlur={() => setOpen(false)}
        onKeyDown={(e) => { if (e.key === 'Escape') setOpen(false) }}
        style={{
          background: 'none',
          border: 'none',
          padding: '0 0.15rem',
          margin: 0,
          cursor: 'help',
          color: 'var(--text-muted)',
          fontSize: 'var(--type-label)',
          lineHeight: 1,
          // RS-06: this was a 10x14px hit area — a 24px minimum keeps it tappable
          // without pushing the label it sits beside out of alignment.
          display: 'inline-flex',
          alignItems: 'center',
          justifyContent: 'center',
          minWidth: 24,
          minHeight: 24,
        }}
      >
        <span aria-hidden="true">&#9432;</span>
      </button>
      {open ? (
        <span
          role="tooltip"
          id={id}
          style={{
            position: 'absolute',
            [side === 'top' ? 'bottom' : 'top']: '1.4rem',
            left: 0,
            zIndex: 'var(--z-toast)',
            width: '17rem',
            maxWidth: '70vw',
            padding: '0.5rem 0.6rem',
            background: 'var(--color-bg-elevated)',
            border: '1px solid var(--color-border)',
            borderRadius: 'var(--radius-sm)',
            boxShadow: 'var(--shadow-md)',
            color: 'var(--text-secondary)',
            fontSize: 'var(--type-micro)',
            lineHeight: 1.5,
            whiteSpace: 'normal',
            textTransform: 'none',
            letterSpacing: 0,
            fontWeight: 400,
            pointerEvents: 'none',
          }}
        >
          {children}
        </span>
      ) : null}
    </span>
  )
}
