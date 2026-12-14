import React, { useState, useCallback } from 'react'
import PanelHeader from './PanelHeader'
import Dialog from '../../components/ui/Dialog'

// Reusable "expand to fullscreen" wrapper for a chart/table panel — a
// fixed-position overlay filling the viewport when expanded, so a dense
// chart can be read up close without losing the surrounding page (Escape
// or the toggle button returns it to its original spot). Charts inside
// keep their existing fixed height; this isolates the panel from page
// clutter rather than reflowing chart internals to fill the larger space,
// which would require every chart consumer to accept a dynamic height.
//
// CP-06: the expanded state now renders through the shared `Dialog`, so it gets a
// real focus trap, focus restore to the toggle button, body scroll lock and an
// Escape that cannot leak to page-level shortcut handlers (audit A-10).
export default function FullscreenPanel({ title, children, className = 'glass-panel' }) {
  const [expanded, setExpanded] = useState(false)
  const toggleRef = React.useRef(null)

  const close = useCallback(() => {
    setExpanded(false)
    // Dialog restores focus to whatever was focused when it opened; when the
    // overlay is dismissed by clicking the page, make sure the toggle gets it back.
    requestAnimationFrame(() => toggleRef.current?.focus())
  }, [])

  const toggle = (
    <button
      type="button"
      ref={toggleRef}
      onClick={() => setExpanded(x => !x)}
      title={expanded ? 'Exit fullscreen (Esc)' : 'Expand to fullscreen'}
      aria-label={expanded ? `Exit fullscreen for ${title}` : `Expand ${title} to fullscreen`}
      aria-expanded={expanded}
      style={{
        background: 'none', border: 'none', cursor: 'pointer', color: 'var(--text-muted)',
        fontSize: 'var(--type-body)', padding: '0 0.3rem', lineHeight: 1,
      }}
    >
      {expanded ? '⤡' : '⤢'}
    </button>
  )

  if (!expanded) {
    return (
      <div className={className} style={{ padding: '1rem' }}>
        <PanelHeader title={title} right={toggle} />
        {children}
      </div>
    )
  }

  return (
    <>
      <div className={className} style={{ padding: '1rem' }}>
        <PanelHeader title={title} right={toggle} />
        {children}
      </div>
      <Dialog
        open={expanded}
        onClose={close}
        ariaLabel={`${title} — fullscreen`}
        zIndex="var(--z-dialog)"
        containerStyle={{ background: 'var(--color-bg-primary)', backdropFilter: 'none' }}
        panelStyle={{
          width: '100%', height: '100%', padding: '1.5rem',
          display: 'flex', flexDirection: 'column', overflow: 'auto',
        }}
      >
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.8rem' }}>
          <div style={{ fontSize: 'var(--type-sm)', color: 'var(--text-secondary)', letterSpacing: '0.08em', textTransform: 'uppercase' }}>
            {title}
          </div>
          <button
            type="button"
            onClick={close}
            aria-label={`Exit fullscreen for ${title}`}
            style={{
              background: 'none', border: '1px solid var(--color-border)', borderRadius: 'var(--radius-sm)',
              cursor: 'pointer', color: 'var(--text-secondary)', padding: '0.2rem 0.6rem', fontSize: 'var(--type-sm)',
            }}
          >
            ⤡ Exit
          </button>
        </div>
        <div style={{ flex: 1, minHeight: 0 }}>{children}</div>
      </Dialog>
    </>
  )
}
