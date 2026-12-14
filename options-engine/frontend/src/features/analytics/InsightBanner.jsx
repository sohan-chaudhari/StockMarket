import React from 'react'

// 2026-07-15: bullish/bearish used to be the teal/orange instrument colors
// (call/put identity) instead of the signal-direction colors every badge
// and metric tile on the platform uses (var(--signal-bullish/bearish),
// green/red — see SignalBadge.jsx's own comment on why that split exists).
// That meant a page's header badge and the insight banner directly below
// it could show two different colors for the identical word "bullish" —
// found on every page in the Positioning group. Aligned to the same
// green/red pair here so the two always agree.
const TONE_STYLE = {
  bullish: { border: 'var(--signal-bullish)', bg: 'rgba(92,214,138,0.06)', text: 'var(--signal-bullish)' },
  bearish: { border: 'var(--signal-bearish)', bg: 'rgba(232,145,145,0.06)', text: 'var(--signal-bearish)' },
  neutral: { border: 'var(--signal-neutral)', bg: 'rgba(100,116,139,0.06)', text: '#94A3B8' },
  warn: { border: '#D69E2E', bg: 'rgba(214,158,46,0.06)', text: '#D69E2E' },
}

// A single, unmissable "what's happening and why" line — the institutional-
// design goal is "answer in 3 seconds," so this always renders as the first
// thing under a page's metrics row, never buried in a table or tooltip.
export default function InsightBanner({ text, tone = 'neutral', icon }) {
  if (!text) return null
  const s = TONE_STYLE[tone] || TONE_STYLE.neutral
  return (
    <div
      className="glass-panel panel panel--banner"
      style={{
        borderLeft: `3px solid ${s.border}`,
        background: s.bg,
        display: 'flex', alignItems: 'flex-start', gap: '0.6rem',
      }}
    >
      {icon && <span style={{ fontSize: 'var(--type-body)', lineHeight: 1, marginTop: '0.1rem' }}>{icon}</span>}
      <div style={{ fontSize: 'var(--type-sm)', lineHeight: 1.5, color: '#E2E8F0', fontFamily: 'var(--font-mono)' }}>
        {text}
      </div>
    </div>
  )
}
