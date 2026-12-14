import React, { useState } from 'react'

// Generic segmented-tab control for switching between a workspace's
// constituent sections — extracted from DealerGreeksWorkspace once a 2nd/3rd/
// 4th workspace (Dealer Intelligence, Flow & Buildup, Volatility Regime)
// needed the same pattern for their own sub-sections.
//
// Why tabs instead of a vertical stack: both the Sensibull and Bloomberg
// reference material studied for this pass consistently favor switching
// between related analyses via a tab/segmented-control row over stacking
// them in one long scroll — Sensibull's own "Open Interest" page, for
// example, tabs between OI Change / Open Interest / Multistrike OI / Fut OI
// vs Time rather than showing all four at once. For a terminal meant to stay
// open all day, less scrolling per glance matters more than seeing
// everything at once — the workspace's narrative banner (rendered by the
// caller, above this component) already gives the "what's happening" summary
// without needing every section visible simultaneously.
//
// Persists the active tab to localStorage under `storageKey` so a trader's
// preferred sub-view survives a reload — the same behavior
// DealerGreeksWorkspace already had, generalized here.
//
//   const [active, setActive] = useWorkspaceTab('leverage_flow_tab', 'flow')
//   <WorkspaceTabs tabs={TABS} active={active} onChange={setActive} />
export function useWorkspaceTab(storageKey, defaultKey) {
  const [active, setActiveState] = useState(() => {
    try { return localStorage.getItem(storageKey) || defaultKey } catch { return defaultKey }
  })
  const setActive = (key) => {
    setActiveState(key)
    try { localStorage.setItem(storageKey, key) } catch { /* private mode — tab just won't persist */ }
  }
  return [active, setActive]
}

// `variant="nested"` renders a visually quieter tab row for tabs that live
// INSIDE another tab's content (e.g. the Gamma/Delta/Vanna/Charm tabs shown
// when a workspace's own outer "Dealer Greeks" tab is selected). Without
// this, two tab levels sitting one above the other would look identical and
// the trader couldn't tell which row switches the whole workspace section
// vs. which just switches within it — the same visual hierarchy Sensibull
// keeps between its global nav tabs, page-level tabs, and inline toggles.
export default function WorkspaceTabs({ tabs, active, onChange, ariaLabel, variant = 'primary', idBase }) {
  const nested = variant === 'nested'
  const listRef = React.useRef(null)

  // CP-07: the tablist had `role="tab"` + `aria-selected` but no keyboard
  // handling, so a keyboard user had to Tab through every tab instead of using
  // the arrow keys the ARIA tabs pattern expects. Roving focus + Home/End now
  // match the pattern; `aria-controls` is emitted when the caller supplies
  // `idBase` (so the panel can be labelled by its tab).
  const onKeyDown = (e) => {
    const idx = tabs.findIndex(t => t.key === active)
    if (idx < 0) return
    let next = null
    if (e.key === 'ArrowRight' || e.key === 'ArrowDown') next = (idx + 1) % tabs.length
    else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') next = (idx - 1 + tabs.length) % tabs.length
    else if (e.key === 'Home') next = 0
    else if (e.key === 'End') next = tabs.length - 1
    if (next == null) return
    e.preventDefault()
    onChange(tabs[next].key)
    const buttons = listRef.current?.querySelectorAll('[role="tab"]')
    buttons?.[next]?.focus()
  }

  return (
    <div
      ref={listRef}
      role="tablist"
      aria-label={ariaLabel}
      onKeyDown={onKeyDown}
      style={{ display: 'flex', gap: nested ? '0.25rem' : '0.3rem', flexWrap: 'wrap' }}
    >
      {tabs.map(t => {
        const on = t.key === active
        return (
          <button
            key={t.key}
            role="tab"
            type="button"
            id={idBase ? `${idBase}-tab-${t.key}` : undefined}
            aria-controls={idBase ? `${idBase}-panel-${t.key}` : undefined}
            aria-selected={on}
            tabIndex={on ? 0 : -1}
            onClick={() => onChange(t.key)}
            style={{
              display: 'flex', alignItems: 'center', gap: '0.4rem',
              fontSize: nested ? '0.65rem' : '0.72rem', padding: nested ? '0.3rem 0.65rem' : '0.4rem 0.8rem',
              borderRadius: nested ? '5px' : '7px', cursor: 'pointer',
              fontFamily: 'var(--font-mono)', letterSpacing: '0.02em',
              background: on ? (nested ? 'rgba(148,163,184,0.12)' : 'rgba(74,127,179,0.16)') : 'rgba(255,255,255,0.03)',
              border: on
                ? (nested ? '1px solid rgba(148,163,184,0.4)' : '1px solid rgba(74,127,179,0.45)')
                : '1px solid var(--color-border)',
              color: on ? (nested ? '#CBD5E1' : 'var(--color-accent-blue)') : 'var(--text-muted)', fontWeight: on ? 700 : 400,
              transition: 'background 0.15s ease, border-color 0.15s ease',
            }}
          >
            {t.glyph && <span style={{ fontSize: nested ? '0.72rem' : '0.85rem', fontWeight: 700, opacity: on ? 1 : 0.7 }}>{t.glyph}</span>}
            {t.label}
          </button>
        )
      })}
    </div>
  )
}
