import React, { useState, useEffect, useRef, useMemo, useCallback } from 'react'
import { Link, useLocation, useNavigate } from 'react-router-dom'
import { Search, ChevronDown, Menu } from 'lucide-react'
import Dialog from '../../components/ui/Dialog'
import { SECTIONS } from './AnalyticsNavRail'

const GROUP_ORDER = ['Positioning', 'Flow & OI', 'Volatility', 'Chain & Screen', 'Trade', 'Tools']

function groupSections() {
  const byGroup = new Map(GROUP_ORDER.map(g => [g, []]))
  for (const s of SECTIONS) {
    if (!byGroup.has(s.group)) byGroup.set(s.group, [])
    byGroup.get(s.group).push(s)
  }
  return GROUP_ORDER.map(g => ({ group: g, items: byGroup.get(g) || [] })).filter(g => g.items.length > 0)
}

const GROUPS = groupSections()

// Institutional-terminal styling: a neutral elevated strip, a fine accent->gold
// hairline along the top edge, and a hard bottom border so the bar reads as its
// own instrument rather than floating text.
const barStyle = {
  display: 'flex', alignItems: 'center',
  padding: '0.45rem 0.85rem',
  background: 'linear-gradient(180deg, rgba(26,26,26,0.98) 0%, rgba(15,15,15,0.99) 100%)',
  borderRadius: 'var(--radius-md)',
  position: 'relative',
  zIndex: 'var(--z-nav)',
  border: '1px solid var(--color-border)',
  boxShadow: 'var(--shadow-sm), inset 0 1px 0 rgba(255,255,255,0.03)',
}

const topHairlineStyle = {
  position: 'absolute', top: 0, left: '14px', right: '14px', height: '1px',
  background: 'linear-gradient(90deg, rgba(74,127,179,0.6), rgba(201,180,115,0.35), transparent 85%)',
  pointerEvents: 'none',
}

const brandStyle = {
  display: 'flex', alignItems: 'center', gap: '0.4rem',
  padding: '0 0.2rem',
  fontFamily: 'var(--font-mono)', fontSize: 'var(--type-label)', fontWeight: 700,
  letterSpacing: '0.14em', textTransform: 'uppercase',
  color: 'var(--color-accent-blue)', flexShrink: 0, whiteSpace: 'nowrap',
}

// SH-03: the strip is a keyboard-operable disclosure navigation
// (`aria-expanded` + `aria-controls` on each group button, links reachable by
// Tab, Arrow keys, Home/End and Escape inside the menu). Type raised from
// 0.62rem to 0.78rem — the audit's U-09/SH-03 finding — while keeping the
// mono-uppercase treatment that is this product's own identity.
const btnBase = {
  display: 'flex', alignItems: 'center', gap: '0.3rem',
  background: 'none', border: '1px solid transparent', cursor: 'pointer',
  // D-01: was 27px — 5px shorter than every other control on the page (Button sm is
  // 32px, the field height 36px). The nav strip now sits on the same control scale.
  minHeight: 32,
  padding: '0.4rem 0.7rem', borderRadius: 'var(--radius-sm)',
  fontSize: 'var(--type-sm)', fontFamily: 'var(--font-mono)', fontWeight: 600,
  color: 'var(--text-muted)', whiteSpace: 'nowrap',
  letterSpacing: '0.04em',
  textTransform: 'uppercase',
  transition: 'color 0.15s, background 0.15s, border-color 0.15s',
  lineHeight: 1,
}

const linkBase = {
  display: 'block', textDecoration: 'none',
  padding: '0.45rem 0.7rem', borderRadius: '6px',
  fontSize: 'var(--type-sm)', fontFamily: 'var(--font-mono)',
  color: 'var(--text-primary-alt)', cursor: 'pointer',
  transition: 'background 0.15s, color 0.15s',
}

const dropdownBase = {
  position: 'absolute', top: '100%', left: 0, zIndex: 'var(--z-header-menu)',
  minWidth: '215px',
  background: 'var(--color-bg-elevated)',
  border: '1px solid var(--color-border)',
  borderTop: '2px solid rgba(74,127,179,0.55)',
  borderRadius: 'var(--radius-sm)',
  boxShadow: 'var(--shadow-md)',
  padding: '0.4rem',
  marginTop: '8px',
  overflow: 'hidden',
}

const dropdownCaptionStyle = {
  fontSize: 'var(--type-micro)', color: 'var(--text-muted)', letterSpacing: '0.1em',
  textTransform: 'uppercase', padding: '0.2rem 0.7rem 0.35rem',
}

const inputBase = {
  // Right padding reserves room for the "/" keycap hint (kbdStyle below) so
  // placeholder/typed text never renders underneath it.
  fontSize: 'var(--type-sm)', padding: '0 1.5rem 0 1.9rem',
  height: 32,
  borderRadius: 'var(--radius-sm)', background: 'rgba(255,255,255,0.02)',
  border: '1px solid var(--color-border)', color: 'var(--text-primary-alt)',
  fontFamily: 'var(--font-mono)', outline: 'none',
  transition: 'width 0.2s ease, border-color 0.2s ease, box-shadow 0.2s ease',
  boxSizing: 'border-box',
}

const dividerStyle = {
  width: '1px', height: '18px',
  background: 'var(--color-border)',
  flexShrink: 0,
}

const kbdStyle = {
  position: 'absolute', right: '0.5rem', top: '50%', transform: 'translateY(-50%)',
  fontSize: 'var(--type-micro)', color: 'var(--text-muted)', fontFamily: 'var(--font-mono)',
  pointerEvents: 'none', padding: '0.05rem 0.35rem',
  border: '1px solid var(--color-border)', borderRadius: '4px',
  background: 'rgba(255,255,255,0.03)', lineHeight: 1.4,
}

const menuId = (group) => `nav-menu-${group.replace(/[^a-z0-9]+/gi, '-').toLowerCase()}`

export default function AnalyticsTopBar() {
  const location = useLocation()
  const navigate = useNavigate()
  const [activeDropdown, setActiveDropdown] = useState(null)
  // Why the menu is open decides whether mouse-leave may close it: a menu opened
  // by click or keyboard must survive the pointer wandering away.
  const [openedBy, setOpenedBy] = useState('pointer')
  const [searchQuery, setSearchQuery] = useState('')
  const [searchFocused, setSearchFocused] = useState(false)
  const [searchHighlight, setSearchHighlight] = useState(0)
  const [hoveredItem, setHoveredItem] = useState(null)
  const [hoveredGroup, setHoveredGroup] = useState(null)
  const [homeHovered, setHomeHovered] = useState(false)
  const [drawerOpen, setDrawerOpen] = useState(false)
  const closeTimerRef = useRef(null)
  const suppressPointerUntilRef = useRef(0)
  const searchRef = useRef(null)
  const barRef = useRef(null)
  const buttonRefs = useRef({})
  const itemRefs = useRef({})

  const isAnalyticsPath = location.pathname.startsWith('/analytics')
  const activeSlug = isAnalyticsPath
    ? location.pathname.replace('/analytics/', '').replace(/\/$/, '') || 'dealer-intelligence'
    : null
  const activeGroup = activeSlug ? SECTIONS.find(s => s.slug === activeSlug)?.group : null
  const isHome = location.pathname === '/'

  const filtered = useMemo(() => {
    const q = searchQuery.trim().toLowerCase()
    if (!q) return []
    return SECTIONS.filter(s => s.label.toLowerCase().includes(q) || s.slug.includes(q))
  }, [searchQuery])

  useEffect(() => { setSearchHighlight(0) }, [searchQuery])

  const closeMenu = useCallback((restoreFocusTo) => {
    setActiveDropdown(null)
    if (restoreFocusTo) {
      // Pointer opens are suppressed briefly: the trigger is focused by this
      // restore, and a hover that is still resting on it must not immediately
      // re-open the menu the user just dismissed with Escape.
      suppressPointerUntilRef.current = Date.now() + 400
      // Returning focus to the trigger is what makes Escape behave the way a
      // keyboard user expects instead of dumping them at the top of the page.
      // Deferred one tick so the close state has flushed first.
      setTimeout(() => {
        const btn = buttonRefs.current[restoreFocusTo]
        if (btn) btn.focus()
      }, 0)
    }
  }, [])

  const openMenu = useCallback((group, source) => {
    if (closeTimerRef.current) clearTimeout(closeTimerRef.current)
    // A menu dismissed with Escape/keyboard must not be re-opened a moment later
    // by the pointer that happens to be resting on the trigger — otherwise the
    // keypress appears to do nothing. Pointer opens are ignored for a short
    // window after a keyboard close.
    if (source === 'pointer' && Date.now() < suppressPointerUntilRef.current) return
    setOpenedBy(source)
    setActiveDropdown(group)
  }, [])

  const focusItem = (group, index) => {
    const items = itemRefs.current[group] || []
    if (!items.length) return
    const next = (index + items.length) % items.length
    items[next]?.focus()
  }

  const itemIndex = (group) => {
    const items = itemRefs.current[group] || []
    return items.indexOf(document.activeElement)
  }

  // Keep the ref arrays in sync with what actually rendered.
  const setItemRef = (group, idx) => (node) => {
    if (!itemRefs.current[group]) itemRefs.current[group] = []
    itemRefs.current[group][idx] = node
  }

  useEffect(() => {
    const onKeyDown = (e) => {
      if (e.key === '/' && document.activeElement !== searchRef.current) {
        const tag = document.activeElement?.tagName
        if (tag === 'INPUT' || tag === 'TEXTAREA' || document.activeElement?.isContentEditable) return
        e.preventDefault()
        searchRef.current?.focus()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [])

  // A menu opened by click/keyboard must close on an outside click, not only on
  // mouse-leave (which it deliberately ignores once it is keyboard-owned).
  useEffect(() => {
    if (!activeDropdown) return
    const onPointerDown = (e) => {
      if (barRef.current && !barRef.current.contains(e.target)) closeMenu()
    }
    document.addEventListener('mousedown', onPointerDown)
    return () => document.removeEventListener('mousedown', onPointerDown)
  }, [activeDropdown, closeMenu])

  // Route change: close whatever was open.
  useEffect(() => { setActiveDropdown(null) }, [location.pathname])

  const scheduleClose = () => {
    if (openedBy !== 'pointer') return
    if (closeTimerRef.current) clearTimeout(closeTimerRef.current)
    closeTimerRef.current = setTimeout(() => setActiveDropdown(null), 300)
  }

  const cancelClose = () => {
    if (closeTimerRef.current) clearTimeout(closeTimerRef.current)
  }

  const onGroupKeyDown = (e, group) => {
    const isOpen = activeDropdown === group
    if (e.key === 'ArrowDown' || e.key === 'Enter' || e.key === ' ') {
      if (!isOpen) {
        e.preventDefault()
        openMenu(group, 'key')
        // Wait for the menu to mount before moving focus into it.
        setTimeout(() => focusItem(group, 0), 0)
      } else if (e.key === 'ArrowDown') {
        e.preventDefault()
        focusItem(group, 0)
      }
    } else if (e.key === 'Escape' && isOpen) {
      e.preventDefault()
      closeMenu(group)
    }
  }

  const onMenuKeyDown = (e, group) => {
    const idx = itemIndex(group)
    if (e.key === 'ArrowDown') {
      e.preventDefault()
      focusItem(group, idx + 1)
    } else if (e.key === 'ArrowUp') {
      e.preventDefault()
      focusItem(group, idx - 1)
    } else if (e.key === 'Home') {
      e.preventDefault()
      focusItem(group, 0)
    } else if (e.key === 'End') {
      e.preventDefault()
      focusItem(group, -1)
    } else if (e.key === 'Escape') {
      e.preventDefault()
      closeMenu(group)
    } else if (e.key === 'Tab') {
      // Let Tab continue through the page, but do not leave a stray open menu.
      setActiveDropdown(null)
    }
  }

  const onSearchKeyDown = (e) => {
    if (e.key === 'Escape') {
      setSearchQuery('')
      searchRef.current?.blur()
    } else if (e.key === 'ArrowDown') {
      e.preventDefault()
      setSearchHighlight(h => Math.min(h + 1, filtered.length - 1))
    } else if (e.key === 'ArrowUp') {
      e.preventDefault()
      setSearchHighlight(h => Math.max(h - 1, 0))
    } else if (e.key === 'Enter' && filtered[searchHighlight]) {
      e.preventDefault()
      // searchHighlight tracks both ArrowUp/Down and mouse hover over the
      // results list (onMouseEnter below), so this lands on whichever result
      // is currently highlighted -- the first one by default, or wherever
      // the mouse last hovered.
      navigate(`/analytics/${filtered[searchHighlight].slug}`)
      searchRef.current?.blur()
      setSearchQuery('')
    }
  }

  return (
    <nav aria-label="Analytics sections" style={barStyle} ref={barRef}>
      <div style={topHairlineStyle} aria-hidden="true" />

      {/* Brand + Home + Groups share one flexible row, so the strip fans out to
          fill the bar instead of bunching left with dead space before search.
          RS-01: this row must NEVER be a scroll container. The original fix for
          the 900-1080px squeeze set overflowX:'auto', which per spec forces
          overflow-y to compute to 'auto' as well — turning the strip into a clip
          box. The group dropdowns below are position:absolute/top:100% children
          of this row, so they were clipped away entirely and only reachable by
          scrolling inside the 32px-tall header (reported live 2026-10-30).
          flexWrap gets the same no-sideways-scroll guarantee without clipping. */}
      <div className="nav-strip-groups" style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'space-evenly', flexWrap: 'wrap', rowGap: '2px', minWidth: 0 }}>
        <div style={brandStyle} aria-hidden="true">
          <span style={{
            width: '6px', height: '6px', borderRadius: '2px', display: 'inline-block',
            background: 'linear-gradient(135deg, var(--color-accent), var(--color-warning))',
          }} />
          Analytics
        </div>
        <div style={dividerStyle} aria-hidden="true" />

        {/* HOME */}
        <Link
          to="/"
          aria-current={isHome ? 'page' : undefined}
          onMouseEnter={() => setHomeHovered(true)}
          onMouseLeave={() => setHomeHovered(false)}
          style={{
            ...btnBase,
            textDecoration: 'none',
            borderColor: isHome ? 'rgba(74,127,179,0.45)' : 'transparent',
            padding: '0.35rem 0.8rem',
            color: isHome ? 'var(--color-accent-blue)' : homeHovered ? 'var(--text-secondary)' : 'var(--text-muted)',
            background: isHome ? 'rgba(74,127,179,0.14)' : homeHovered ? 'rgba(255,255,255,0.03)' : 'transparent',
          }}
        >
          ⌂ Home
        </Link>

        <div style={dividerStyle} aria-hidden="true" />

        {/* Group buttons — disclosure pattern: aria-expanded + aria-controls. */}
        {GROUPS.map(({ group, items }, idx) => {
          const isActive = group === activeGroup
          const isHovered = hoveredGroup === group
          const isOpen = activeDropdown === group
          const id = menuId(group)
          return (
            <React.Fragment key={group}>
              {idx > 0 && <div style={dividerStyle} aria-hidden="true" />}
              <div
                style={{ position: 'relative' }}
                onMouseEnter={() => { openMenu(group, 'pointer'); setHoveredGroup(group) }}
                onMouseLeave={() => { scheduleClose(); setHoveredGroup(null) }}
              >
                <button
                  type="button"
                  ref={(node) => { buttonRefs.current[group] = node }}
                  aria-expanded={isOpen}
                  aria-controls={isOpen ? id : undefined}
                  data-active-group={isActive ? 'true' : undefined}
                  onClick={() => {
                    if (isOpen) closeMenu()
                    else openMenu(group, 'key')
                  }}
                  onKeyDown={(e) => onGroupKeyDown(e, group)}
                  style={{
                    ...btnBase,
                    borderColor: isActive || isOpen ? 'rgba(74,127,179,0.35)' : 'transparent',
                    color: isActive ? 'var(--color-accent-blue)' : isOpen ? 'var(--color-text-primary)' : isHovered ? 'var(--text-secondary)' : 'var(--text-muted)',
                    background: isActive || isOpen ? 'rgba(74,127,179,0.12)' : isHovered ? 'rgba(255,255,255,0.03)' : 'transparent',
                  }}
                >
                  {group}
                  <ChevronDown
                    size={12}
                    strokeWidth={2.5}
                    aria-hidden="true"
                    style={{
                      transition: 'transform 0.15s ease', opacity: isActive || isOpen ? 0.95 : 0.55,
                      transform: isOpen ? 'rotate(180deg)' : 'rotate(0deg)',
                    }}
                  />
                </button>
                {isActive && (
                  <div aria-hidden="true" style={{
                    position: 'absolute', bottom: '2px', left: '0.7rem', right: '0.7rem',
                    height: '2px',
                    background: 'var(--color-accent)',
                    borderRadius: '2px',
                    opacity: 0.85,
                  }} />
                )}
                {isOpen && (
                  <div
                    id={id}
                    aria-label={group}
                    style={dropdownBase}
                    onMouseEnter={cancelClose}
                    onMouseLeave={scheduleClose}
                    onKeyDown={(e) => onMenuKeyDown(e, group)}
                  >
                    <div style={dropdownCaptionStyle} aria-hidden="true">{group}</div>
                    {items.map(({ slug, label, ready }, i) => {
                      const isItemActive = slug === activeSlug
                      const isItemHovered = hoveredItem === slug
                      return (
                        <Link
                          key={slug}
                          to={`/analytics/${slug}`}
                          ref={setItemRef(group, i)}
                          aria-current={isItemActive ? 'page' : undefined}
                          onMouseEnter={() => setHoveredItem(slug)}
                          onMouseLeave={() => setHoveredItem(null)}
                          onClick={() => setActiveDropdown(null)}
                          style={{
                            ...linkBase,
                            color: isItemActive ? 'var(--color-accent-blue)' : ready ? 'var(--text-primary-alt)' : 'var(--text-muted)',
                            background: isItemActive ? 'rgba(74,127,179,0.14)' : isItemHovered ? 'rgba(255,255,255,0.05)' : 'transparent',
                            borderLeft: isItemActive ? '2px solid var(--color-accent)' : '2px solid transparent',
                            opacity: ready ? 1 : 0.55,
                            cursor: ready ? 'pointer' : 'default',
                          }}
                        >
                          {label}
                          {!ready && <span style={{ fontSize: 'var(--type-micro)', marginLeft: '0.35rem', color: 'var(--text-muted)' }}>soon</span>}
                        </Link>
                      )
                    })}
                  </div>
                )}
              </div>
            </React.Fragment>
          )
        })}
      </div>

      {/* SH-04: below 900px the strip is replaced by this trigger. */}
      <button
        type="button"
        className="nav-mobile-trigger"
        aria-haspopup="dialog"
        aria-expanded={drawerOpen}
        onClick={() => setDrawerOpen(true)}
        style={{
          ...btnBase,
          // Let the .nav-mobile-trigger class own visibility. btnBase sets
          // display:'flex' inline, which defeated the `display:none` rule and
          // made this trigger visible at EVERY width — a duplicate nav
          // affordance beside the strip it is only meant to replace below 900px
          // (found live 2026-10-30).
          display: undefined,
          gap: '0.35rem',
          border: '1px solid var(--color-border)',
          color: 'var(--text-secondary)',
          flexShrink: 0,
          marginLeft: '0.4rem',
        }}
      >
        <Menu size={14} aria-hidden="true" />
        Sections
      </button>

      <Dialog
        open={drawerOpen}
        onClose={() => setDrawerOpen(false)}
        title="Analytics sections"
        restoreFocusRef={null}
        containerStyle={{ alignItems: 'flex-start', justifyContent: 'flex-start', padding: '0.75rem' }}
        panelStyle={{
          width: '100%',
          maxHeight: 'calc(100vh - 1.5rem)',
          overflowY: 'auto',
          background: 'var(--color-bg-elevated)',
          border: '1px solid var(--color-border)',
          borderRadius: 'var(--radius-md)',
          padding: '0.9rem',
        }}
      >
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.6rem' }}>
          <span style={{ fontFamily: 'var(--font-mono)', fontSize: 'var(--type-sm)', letterSpacing: '0.08em', textTransform: 'uppercase', color: 'var(--text-secondary)' }}>
            Analytics sections
          </span>
          <button
            type="button"
            onClick={() => setDrawerOpen(false)}
            aria-label="Close sections"
            style={{ background: 'none', border: '1px solid var(--color-border)', borderRadius: 'var(--radius-sm)', color: 'var(--text-secondary)', padding: '0.2rem 0.55rem', fontSize: 'var(--type-sm)', cursor: 'pointer' }}
          >
            Close
          </button>
        </div>
        <Link
          to="/"
          onClick={() => setDrawerOpen(false)}
          aria-current={isHome ? 'page' : undefined}
          style={{ ...linkBase, display: 'block', marginBottom: '0.4rem', color: isHome ? 'var(--color-accent-blue)' : 'var(--text-primary-alt)' }}
        >
          ⌂ Home
        </Link>
        {GROUPS.map(({ group, items }) => (
          <div key={group} style={{ marginBottom: '0.5rem' }}>
            <div style={dropdownCaptionStyle} aria-hidden="true">{group}</div>
            {items.map(({ slug, label, ready }) => (
              <Link
                key={slug}
                to={`/analytics/${slug}`}
                onClick={() => setDrawerOpen(false)}
                aria-current={slug === activeSlug ? 'page' : undefined}
                style={{
                  ...linkBase,
                  display: 'block',
                  color: slug === activeSlug ? 'var(--color-accent-blue)' : ready ? 'var(--text-primary-alt)' : 'var(--text-muted)',
                  background: slug === activeSlug ? 'var(--state-selected-bg)' : 'transparent',
                  borderLeft: slug === activeSlug ? '2px solid var(--color-accent)' : '2px solid transparent',
                  opacity: ready ? 1 : 0.55,
                }}
              >
                {label}
              </Link>
            ))}
          </div>
        ))}
      </Dialog>

      {/* Search */}
      <div style={{ position: 'relative', flexShrink: 0, marginLeft: '0.6rem' }}>
        <Search
          size={13}
          strokeWidth={2.25}
          aria-hidden="true"
          style={{
            position: 'absolute', left: '0.6rem', top: '50%', transform: 'translateY(-50%)',
            color: searchFocused ? 'var(--color-accent-blue)' : 'var(--text-muted)', pointerEvents: 'none',
            transition: 'color 0.15s ease',
          }}
        />
        <input
          ref={searchRef}
          type="search"
          value={searchQuery}
          aria-label="Search analytics sections"
          aria-expanded={!!searchQuery}
          aria-controls={searchQuery ? 'nav-search-results' : undefined}
          onChange={e => setSearchQuery(e.target.value)}
          onKeyDown={onSearchKeyDown}
          onFocus={() => setSearchFocused(true)}
          onBlur={() => { if (!searchQuery) setSearchFocused(false) }}
          placeholder="Search…"
          style={{
            ...inputBase,
            width: searchFocused ? '210px' : '148px',
            borderColor: searchFocused ? 'rgba(74,127,179,0.5)' : 'var(--color-border)',
            boxShadow: searchFocused ? '0 0 0 3px rgba(74,127,179,0.12)' : 'none',
          }}
        />
        {!searchQuery && !searchFocused && (
          <span style={kbdStyle} aria-hidden="true">/</span>
        )}
        {searchQuery && (
          <div id="nav-search-results" style={{
            position: 'absolute', top: '100%', right: 0, left: 0, zIndex: 'var(--z-header-menu)',
            background: 'var(--color-bg-elevated)',
            border: '1px solid var(--color-border)',
            borderTop: '2px solid rgba(74,127,179,0.45)',
            borderRadius: 'var(--radius-sm)',
            boxShadow: 'var(--shadow-md)',
            padding: '0.35rem',
            marginTop: '8px',
            minWidth: '215px',
          }}>
            {filtered.length === 0 && (
              <div style={{ fontSize: 'var(--type-sm)', color: 'var(--text-muted)', padding: '0.5rem 0.6rem', textAlign: 'center' }}>
                No matches
              </div>
            )}
            {filtered.map(({ slug, label, ready }, i) => (
              <Link
                key={slug}
                to={`/analytics/${slug}`}
                onClick={() => setSearchQuery('')}
                onMouseEnter={() => setSearchHighlight(i)}
                style={{
                  ...linkBase,
                  color: location.pathname === `/analytics/${slug}` ? 'var(--color-accent-blue)' : ready ? 'var(--text-primary-alt)' : 'var(--text-muted)',
                  background: i === searchHighlight ? 'rgba(74,127,179,0.14)' : 'transparent',
                  outline: i === searchHighlight ? '1px solid rgba(74,127,179,0.45)' : 'none',
                  opacity: ready ? 1 : 0.55,
                  cursor: ready ? 'pointer' : 'default',
                }}
              >
                {label}
                {!ready && <span style={{ fontSize: 'var(--type-micro)', marginLeft: '0.35rem', color: 'var(--text-muted)' }}>soon</span>}
              </Link>
            ))}
          </div>
        )}
      </div>
    </nav>
  )
}
