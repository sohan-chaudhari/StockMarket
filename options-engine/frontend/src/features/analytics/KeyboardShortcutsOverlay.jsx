import React, { useEffect, useState } from 'react'

const SHORTCUTS = [
  { keys: ['⌘/Ctrl', 'K'], desc: 'Open the command palette — jump to any section by name' },
  { keys: ['/'], desc: 'Focus the sidebar search' },
  { keys: ['['], desc: 'Previous section' },
  { keys: [']'], desc: 'Next section' },
  { keys: ['Esc'], desc: 'Close an open overlay (palette, fullscreen chart, this list)' },
  { keys: ['⤢'], desc: 'Expand a chart panel to fullscreen (click the icon in its header)' },
  { keys: ['?'], desc: 'Show this shortcuts list' },
]

const kbdStyle = {
  display: 'inline-block', minWidth: '1.6em', textAlign: 'center', padding: '0.15rem 0.4rem',
  borderRadius: '4px', background: 'rgba(255,255,255,0.06)', border: '1px solid var(--color-border)',
  color: '#E2E8F0', fontFamily: 'var(--font-mono)', fontSize: 'var(--type-label)',
}

// "?" is the de-facto convention (GitHub, Slack, Notion, Linear) for a
// shortcuts help overlay — added once the platform accumulated enough
// distinct shortcuts (nav search, prev/next, command palette, fullscreen)
// that discoverability itself became the gap, not any single shortcut.
export default function KeyboardShortcutsOverlay() {
  const [open, setOpen] = useState(false)

  useEffect(() => {
    const onKeyDown = (e) => {
      const tag = document.activeElement?.tagName
      const typing = tag === 'INPUT' || tag === 'TEXTAREA' || document.activeElement?.isContentEditable
      if (e.key === '?' && !typing) {
        e.preventDefault()
        setOpen(o => !o)
      } else if (e.key === 'Escape' && open) {
        setOpen(false)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [open])

  if (!open) return null

  return (
    <div
      onClick={() => setOpen(false)}
      style={{
        position: 'fixed', inset: 0, zIndex: 3100,
        background: 'rgba(5,7,13,0.7)',
        display: 'flex', alignItems: 'center', justifyContent: 'center',
      }}
    >
      <div
        onClick={e => e.stopPropagation()}
        className="glass-panel panel panel--standard"
        role="dialog"
        aria-modal="true"
        aria-labelledby="shortcuts-overlay-title"
        style={{ width: '420px', maxWidth: '90vw' }}
      >
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.9rem' }}>
          <div id="shortcuts-overlay-title" style={{ fontSize: 'var(--type-sm)', fontWeight: 700, color: '#E2E8F0', textTransform: 'uppercase', letterSpacing: '0.06em' }}>
            Keyboard Shortcuts
          </div>
          <button
            onClick={() => setOpen(false)}
            aria-label="Close shortcuts overlay"
            style={{ background: 'none', border: 'none', color: 'var(--text-muted)', cursor: 'pointer', fontSize: 'var(--type-body)' }}
          >
            ✕
          </button>
        </div>
        <div style={{ display: 'flex', flexDirection: 'column', gap: '0.6rem' }}>
          {SHORTCUTS.map(s => (
            <div key={s.desc} style={{ display: 'flex', alignItems: 'center', gap: '0.75rem' }}>
              <div style={{ display: 'flex', gap: '0.25rem', minWidth: '90px' }}>
                {s.keys.map(k => <span key={k} style={kbdStyle}>{k}</span>)}
              </div>
              <span style={{ fontSize: 'var(--type-label)', color: '#94A3B8' }}>{s.desc}</span>
            </div>
          ))}
        </div>
      </div>
    </div>
  )
}
