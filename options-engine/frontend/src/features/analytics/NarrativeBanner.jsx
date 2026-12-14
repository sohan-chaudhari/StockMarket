import React from 'react'

const TONE_COLOR = { bullish: 'var(--signal-bullish)', bearish: 'var(--signal-bearish)', neutral: '#94A3B8' }

function Line({ tag, text, color }) {
  if (!text) return null
  return (
    <div style={{ display: 'flex', gap: '0.5rem', alignItems: 'baseline' }}>
      <span style={{ fontSize: 'var(--type-micro)', color: 'var(--text-muted)', letterSpacing: '0.06em', textTransform: 'uppercase', minWidth: '64px' }}>{tag}</span>
      <span style={{ fontSize: 'var(--type-label)', color: color || '#CBD5E1', lineHeight: 1.5 }}>{text}</span>
    </div>
  )
}

// Generic presentational shell for a workspace's top-of-page narrative
// synthesis — extracted from the first workspace (Dealer Intelligence) once
// a second workspace (Flow & Buildup) needed the identical headline+tinted-
// border+tag/text-line layout. Each workspace supplies its own data-fetching
// wrapper (e.g. MarketNarrativeBanner, FlowNarrativeBanner) that computes a
// `{ headline, tone, lines }` shape via a pure narrative-builder function and
// passes it here; this component only renders.
//
//   <NarrativeBanner title="Market Narrative" headline="..." tone="bullish"
//     lines={[{ tag: 'Why', text: '...' }, { tag: 'Watch', text: '...' }]} />
export default function NarrativeBanner({ title, headline, tone, lines }) {
  const color = TONE_COLOR[tone] || TONE_COLOR.neutral
  return (
    <div className="glass-panel panel panel--compact glass-panel--primary" style={{ borderLeft: `3px solid ${color}` }}>
      <div style={{ fontSize: 'var(--type-micro)', color: 'var(--text-muted)', letterSpacing: '0.08em', textTransform: 'uppercase', marginBottom: '0.5rem' }}>
        {title}
      </div>
      <div style={{ fontSize: 'var(--type-body, 0.95rem)', fontWeight: 700, color, marginBottom: '0.55rem' }}>
        {headline}
      </div>
      <div style={{ display: 'flex', flexDirection: 'column', gap: '0.3rem' }}>
        {(lines || []).map((l, i) => <Line key={i} {...l} />)}
      </div>
    </div>
  )
}
