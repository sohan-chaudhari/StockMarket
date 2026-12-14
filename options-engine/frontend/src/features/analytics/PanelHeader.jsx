import React from 'react'

// Single source of truth for the analytics panel-header label — the small
// uppercase slate caption that titles every glass-panel. It was inlined
// ~60 times with byte-identical styling; centralizing it means a future
// change to header type/color/spacing happens in one place.
//
//   <PanelHeader title="Strike-Level GEX" />
//   <PanelHeader title="Gamma Exposure" right={<SignalBadge .../>} />   // badge on the right
//   <PanelHeader title="Concentration Map" style={{ marginBottom: '0.2rem' }} />  // tighter panels
//
// `title` accepts any node (some callers append a "(last snapshot)" span).
// When `right` is omitted the flex row simply left-aligns the label, which
// is pixel-identical to the old standalone label div.
export default function PanelHeader({ title, right, style }) {
  return (
    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.6rem', ...style }}>
      {/* DS-05: raised from 0.6rem (9.6px, below the readable floor) to the
          type-label token (11px), letter-spacing tightened from .08em to .06em to
          match the reference's label metric. Still a caption, not a title — the
          full Panel title/subtitle API is Phase 3 (CP-01). */}
      <div style={{
        fontSize: 'var(--type-label)', color: 'var(--text-muted)',
        letterSpacing: '0.06em', textTransform: 'uppercase', fontWeight: 500,
      }}>
        {title}
      </div>
      {right}
    </div>
  )
}
