import React, { useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { SECTIONS } from './AnalyticsNavRail'

// Cmd/Ctrl-K command palette — a superset of AnalyticsNavRail's inline "/"
// search: same jump-to-section behavior, but summonable from ANYWHERE on
// the page (not just when the nav rail is focused/visible) via a centered
// modal overlay, matching the institutional-terminal command-palette
// pattern (Bloomberg function codes / VSCode Cmd-K). Scoped honestly to
// navigation only for now — there's no generic "action" registry in this
// app yet (e.g. "open builder with 24000 CE" as a typed command), so this
// does not pretend to support that; it is a fast, global way to JUMP to
// any of the 25 sections by name, nothing more.
export default function CommandPalette() {
  const navigate = useNavigate()
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [highlight, setHighlight] = useState(0)
  const inputRef = useRef(null)

  const results = useMemo(() => {
    const q = query.trim().toLowerCase()
    if (!q) return SECTIONS
    return SECTIONS.filter(s => s.label.toLowerCase().includes(q) || s.slug.includes(q) || s.group.toLowerCase().includes(q))
  }, [query])

  useEffect(() => {
    const onKeyDown = (e) => {
      const isCmdK = (e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k'
      if (isCmdK) {
        e.preventDefault()
        setOpen(o => !o)
      } else if (e.key === 'Escape' && open) {
        setOpen(false)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [open])

  useEffect(() => {
    if (open) {
      setQuery('')
      setHighlight(0)
      // Focus after the modal actually mounts.
      setTimeout(() => inputRef.current?.focus(), 0)
    }
  }, [open])

  useEffect(() => { setHighlight(0) }, [query])

  const goTo = (section) => {
    if (!section) return
    navigate(`/analytics/${section.slug}`)
    setOpen(false)
  }

  const onKeyDown = (e) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault()
      setHighlight(h => Math.min(h + 1, results.length - 1))
    } else if (e.key === 'ArrowUp') {
      e.preventDefault()
      setHighlight(h => Math.max(h - 1, 0))
    } else if (e.key === 'Enter') {
      e.preventDefault()
      goTo(results[highlight])
    } else if (e.key === 'Escape') {
      setOpen(false)
    }
  }

  if (!open) return null

  return (
    <div
      onClick={() => setOpen(false)}
      style={{
        position: 'fixed', inset: 0, zIndex: 3000,
        background: 'rgba(5,7,13,0.7)',
        display: 'flex', alignItems: 'flex-start', justifyContent: 'center',
        paddingTop: '12vh',
      }}
    >
      <div
        onClick={e => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-label="Command palette — jump to a section"
        style={{
          width: '480px', maxWidth: '90vw', maxHeight: '60vh', overflow: 'hidden',
          background: 'var(--color-bg-secondary)', border: '1px solid var(--elevation-primary, rgba(255,255,255,0.16))',
          borderRadius: '10px', boxShadow: '0 20px 60px rgba(0,0,0,0.5)',
          display: 'flex', flexDirection: 'column',
        }}
      >
        <input
          ref={inputRef}
          value={query}
          onChange={e => setQuery(e.target.value)}
          onKeyDown={onKeyDown}
          aria-label="Search sections"
          placeholder="Jump to a section… (name or group)"
          style={{
            padding: '0.8rem 1rem', fontSize: 'var(--type-body)', fontFamily: 'var(--font-mono)',
            background: 'transparent', border: 'none', borderBottom: '1px solid var(--color-border)',
            color: '#E2E8F0', outline: 'none',
          }}
        />
        <div style={{ overflowY: 'auto', padding: '0.4rem' }}>
          {results.length === 0 && (
            <div style={{ padding: '0.75rem', fontSize: 'var(--type-label)', color: 'var(--text-muted)', textAlign: 'center' }}>No matches</div>
          )}
          {results.map((s, i) => (
            <div
              key={s.slug}
              onClick={() => goTo(s)}
              onMouseEnter={() => setHighlight(i)}
              style={{
                display: 'flex', justifyContent: 'space-between', alignItems: 'center',
                padding: '0.5rem 0.7rem', borderRadius: '6px', cursor: 'pointer',
                background: i === highlight ? 'rgba(214,158,46,0.12)' : 'transparent',
              }}
            >
              <span style={{ fontFamily: 'var(--font-mono)', fontSize: 'var(--type-sm)', color: '#E2E8F0' }}>{s.label}</span>
              <span style={{ fontFamily: 'var(--font-mono)', fontSize: 'var(--type-label)', color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.05em' }}>{s.group}</span>
            </div>
          ))}
        </div>
        <div style={{
          padding: '0.4rem 0.8rem', borderTop: '1px solid var(--color-border)',
          fontSize: 'var(--type-label)', color: 'var(--text-muted)', fontFamily: 'var(--font-mono)',
        }}>
          ↑↓ navigate · ↵ open · esc close
        </div>
      </div>
    </div>
  )
}
