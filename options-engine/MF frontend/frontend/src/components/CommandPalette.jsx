import { useEffect, useMemo, useRef, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { useNavigate } from 'react-router-dom'
import {
  Pulse,
  Brain,
  Briefcase,
  Calculator,
  FileText,
  Flask,
  GitDiff,
  SquaresFour,
  MagnifyingGlass,
  SlidersHorizontal,
  Stethoscope,
  Target,
  Eye,
  User,
} from '../components/icons'
import { listFunds } from '../api/funds'
import { Panel, Badge } from './ui'

/**
 * Single source of truth for navigable pages. `Layout` derives its grouped
 * nav from this list so the header and the palette never drift apart.
 */
export const PAGE_JUMPS = [
  { to: '/dashboard', label: 'Dashboard', group: 'Screen', icon: SquaresFour, description: 'Portfolio-ready overview' },
  { to: '/screener', label: 'Screener', group: 'Screen', icon: SlidersHorizontal, description: 'Filter the fund universe' },
  { to: '/compare', label: 'Compare', group: 'Screen', icon: GitDiff, description: 'Side-by-side fund analytics' },
  { to: '/recommendations', label: 'Recommendations', group: 'Plan', icon: Target, description: 'Quant picks with explanations' },
  { to: '/goals', label: 'Goals', group: 'Plan', icon: Target, description: 'Your goals, progress & contributions' },
  { to: '/sip-tools', label: 'SIP & Tax', group: 'Plan', icon: Calculator, description: 'SIP, SWP & tax tools' },
  { to: '/profile', label: 'Profile', group: 'Plan', icon: User, description: 'Investor DNA, risk & preferences' },
  { to: '/portfolio', label: 'Portfolio', group: 'Diagnose', icon: Briefcase, description: 'Your holdings, health & plan' },
  { to: '/watchlist', label: 'Watchlist', group: 'Diagnose', icon: Eye, description: 'Saved funds & alerts' },
  { to: '/system-health', label: 'Health', group: 'Research', icon: Pulse, description: 'Data pipeline status' },
  { to: '/ensemble-model', label: 'Ensemble ML', group: 'Research', icon: Brain, description: 'Model ensemble view' },
  { to: '/model-health', label: 'Model Health', group: 'Research', icon: Stethoscope, description: 'Model diagnostics' },
  { to: '/backtest', label: 'Backtest Lab', group: 'Research', icon: Flask, description: 'Strategy backtests' },
  { to: '/methodology', label: 'Methodology', group: 'Research', icon: FileText, description: 'How every figure is computed' },
]

function SectionLabel({ children }) {
  return (
    <div
      style={{
        padding: '0.5rem 0.75rem 0.25rem',
        fontSize: '0.6rem',
        fontWeight: 600,
        letterSpacing: '0.08em',
        textTransform: 'uppercase',
        color: 'var(--color-text-secondary)',
      }}
    >
      {children}
    </div>
  )
}

function Row({ item, index, active, onHover, onSelect }) {
  const Icon = item.icon
  const isFund = item.type === 'fund'
  return (
    <button
      type="button"
      data-index={index}
      role="option"
      aria-selected={active}
      onMouseEnter={() => onHover(index)}
      onClick={() => onSelect(item)}
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: '0.65rem',
        width: '100%',
        textAlign: 'left',
        padding: '0.55rem 0.75rem',
        borderRadius: '8px',
        border: '1px solid transparent',
        background: active ? 'rgba(74,127,179,0.12)' : 'transparent',
        borderColor: active ? 'rgba(74,127,179,0.25)' : 'transparent',
        color: 'var(--color-text-primary)',
        cursor: 'pointer',
        transition: 'background 0.12s',
      }}
    >
      <span
        style={{
          display: 'inline-flex',
          alignItems: 'center',
          justifyContent: 'center',
          width: '26px',
          height: '26px',
          borderRadius: '7px',
          flexShrink: 0,
          background: 'rgba(255,255,255,0.04)',
          border: '1px solid var(--color-border)',
          color: active ? 'var(--color-accent-blue)' : 'var(--color-text-secondary)',
        }}
      >
          {isFund ? <MagnifyingGlass size={13} /> : Icon ? <Icon size={17} weight="duotone" /> : null}
      </span>
      <span style={{ minWidth: 0, flex: 1 }}>
        <span
          style={{
            display: 'block',
            fontSize: '0.8rem',
            fontWeight: 500,
            overflow: 'hidden',
            textOverflow: 'ellipsis',
            whiteSpace: 'nowrap',
          }}
        >
          {isFund ? item.scheme_name : item.label}
        </span>
        <span
          style={{
            display: 'block',
            fontSize: '0.68rem',
            color: 'var(--text-muted)',
            overflow: 'hidden',
            textOverflow: 'ellipsis',
            whiteSpace: 'nowrap',
          }}
        >
          {isFund
            ? [item.amc_short_name, item.plan_type || item.scheme_category].filter(Boolean).join(' · ')
            : item.description}
        </span>
      </span>
      {isFund ? (
        <Badge variant="blue">Fund</Badge>
      ) : (
        <Badge variant="default">{item.group}</Badge>
      )}
    </button>
  )
}

/**
 * Global command palette. Opens on Ctrl/Cmd-K (or from the header trigger).
 * Searches funds via GET /funds and offers quick page jumps. Controlled by
 * the parent through `open` / `onOpen` / `onClose`.
 */
export default function CommandPalette({ open, onOpen, onClose }) {
  const navigate = useNavigate()
  const [query, setQuery] = useState('')
  const [highlight, setHighlight] = useState(0)
  const inputRef = useRef(null)
  const listRef = useRef(null)
  const dialogRef = useRef(null)
  const onCloseRef = useRef(onClose)
  useEffect(() => { onCloseRef.current = onClose }, [onClose])

  useEffect(() => {
    const onKey = (e) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        if (open) onClose?.()
        else onOpen?.()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open, onOpen, onClose])

  useEffect(() => {
    if (!open) return
    setQuery('')
    setDebouncedQuery('')
    setHighlight(0)
    const t = setTimeout(() => inputRef.current?.focus(), 20)
    return () => clearTimeout(t)
  }, [open])

  // Keyboard-complete dialog: trap Tab inside, close on Escape, restore focus.
  useEffect(() => {
    if (!open) return
    const node = dialogRef.current
    if (!node) return
    const previouslyFocused = document.activeElement
    const FOCUSABLE =
      'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
    const getFocusable = () =>
      Array.from(node.querySelectorAll(FOCUSABLE)).filter((el) => el.offsetParent !== null)

    const onKeyDown = (e) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        onCloseRef.current?.()
        return
      }
      if (e.key !== 'Tab') return
      const items = getFocusable()
      if (items.length === 0) {
        e.preventDefault()
        return
      }
      const first = items[0]
      const last = items[items.length - 1]
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault()
        last.focus()
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault()
        first.focus()
      }
    }

    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('keydown', onKeyDown)
      if (previouslyFocused && typeof previouslyFocused.focus === 'function') {
        previouslyFocused.focus()
      }
    }
  }, [open])

  /* Debounced fund search, CACHED by the query string.
     The 250 ms debounce stays (it stops a request per keystroke), but the result is now a cached
     query rather than `useState`: backspacing and retyping the same prefix is served from cache
     instead of re-hitting the API, which is exactly what happens when someone corrects a typo.
     The fund list is rebuilt nightly, so a 5-minute staleTime is honest. */
  const [debouncedQuery, setDebouncedQuery] = useState('')

  useEffect(() => {
    if (!open) return
    const q = query.trim()
    if (q.length < 2) {
      setDebouncedQuery('')
      return
    }
    const t = setTimeout(() => setDebouncedQuery(q), 250)
    return () => clearTimeout(t)
  }, [query, open])

  const searchQuery = useQuery({
    queryKey: ['fund-search', debouncedQuery],
    enabled: open && debouncedQuery.length >= 2,
    staleTime: 5 * 60 * 1000,
    queryFn: async () => (
      await listFunds({ search: debouncedQuery, per_page: 8, plan_type: 'Direct' })
    ).data?.funds ?? [],
  })
  const funds = searchQuery.data ?? []
  const loading = searchQuery.isFetching

  const pageItems = useMemo(() => {
    const q = query.trim().toLowerCase()
    if (!q) return PAGE_JUMPS.map((p) => ({ type: 'page', key: p.to, ...p }))
    return PAGE_JUMPS.filter(
      (p) =>
        p.label.toLowerCase().includes(q) ||
        p.group.toLowerCase().includes(q) ||
        (p.description || '').toLowerCase().includes(q)
    ).map((p) => ({ type: 'page', key: p.to, ...p }))
  }, [query])

  const fundItems = useMemo(
    () => funds.map((f) => ({ type: 'fund', key: `fund-${f.scheme_code}`, ...f })),
    [funds]
  )

  const flat = useMemo(() => [...pageItems, ...fundItems], [pageItems, fundItems])

  useEffect(() => {
    setHighlight(0)
  }, [query, funds])

  useEffect(() => {
    if (!open) return
    const el = listRef.current?.querySelector(`[data-index="${highlight}"]`)
    el?.scrollIntoView({ block: 'nearest' })
  }, [highlight, open])

  if (!open) return null

  const go = (item) => {
    if (!item) return
    onClose?.()
    if (item.type === 'fund') navigate(`/funds/${item.scheme_code}`)
    else navigate(item.to)
  }

  const onKeyDown = (e) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault()
      setHighlight((h) => Math.min(h + 1, Math.max(flat.length - 1, 0)))
    } else if (e.key === 'ArrowUp') {
      e.preventDefault()
      setHighlight((h) => Math.max(h - 1, 0))
    } else if (e.key === 'Enter') {
      e.preventDefault()
      go(flat[Math.min(highlight, flat.length - 1)])
    } else if (e.key === 'Escape') {
      e.preventDefault()
      onClose?.()
    }
  }

  return (
    <div
      onClick={onClose}
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 'var(--z-dialog)',
        display: 'flex',
        alignItems: 'flex-start',
        justifyContent: 'center',
        padding: '12vh 1rem 1rem',
        background: 'rgba(5,5,5,0.65)',
        backdropFilter: 'blur(4px)',
        WebkitBackdropFilter: 'blur(4px)',
      }}
      className="animate-fade-in"
    >
      <div
        ref={dialogRef}
        onClick={(e) => e.stopPropagation()}
        style={{ width: '100%', maxWidth: '560px' }}
        role="dialog"
        aria-modal="true"
        aria-label="Command palette"
        tabIndex={-1}
      >
        <Panel className="overflow-hidden" bodyFlush>
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: '0.6rem',
              padding: '0.75rem 0.85rem',
              borderBottom: '1px solid var(--color-border)',
            }}
          >
            <MagnifyingGlass size={16} style={{ color: 'var(--color-text-secondary)', flexShrink: 0 }} />
            <input
              ref={inputRef}
              type="text"
              role="combobox"
              aria-label="Search funds or jump to a page"
              aria-expanded={true}
              aria-controls="command-palette-list"
              aria-autocomplete="list"
              aria-activedescendant={flat.length ? `command-palette-opt-${highlight}` : undefined}
              placeholder="Search funds or jump to a page…"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={onKeyDown}
              className="w-full border-0 bg-transparent text-[0.9rem] text-[#E5E7EB] outline-none"
            />
            <button
              type="button"
              onClick={onClose}
              aria-label="Close command palette"
              style={{
                flexShrink: 0,
                display: 'inline-flex',
                alignItems: 'center',
                gap: '0.25rem',
                background: 'rgba(255,255,255,0.04)',
                border: '1px solid var(--color-border)',
                borderRadius: '6px',
                color: 'var(--color-text-secondary)',
                fontFamily: 'var(--font-mono)',
                fontSize: '0.62rem',
                padding: '0.15rem 0.4rem',
                cursor: 'pointer',
              }}
            >
              ESC
            </button>
          </div>

          <div
            id="command-palette-list"
            role="listbox"
            aria-label="Results"
            ref={listRef}
            style={{ maxHeight: '58vh', overflowY: 'auto', padding: '0.35rem' }}
          >
            {pageItems.length > 0 && (
              <>
                <SectionLabel>Pages</SectionLabel>
                {pageItems.map((item, i) => (
                  <Row
                    key={item.key}
                    item={item}
                    index={i}
                    active={highlight === i}
                    onHover={setHighlight}
                    onSelect={go}
                  />
                ))}
              </>
            )}

            {(loading || fundItems.length > 0) && (
              <>
                <SectionLabel>Funds</SectionLabel>
                {loading && fundItems.length === 0 && (
                  <div style={{ padding: '0.5rem 0.75rem', fontSize: '0.75rem', color: 'var(--text-muted)' }}>
                    Searching…
                  </div>
                )}
                {fundItems.map((item, j) => {
                  const index = pageItems.length + j
                  return (
                    <Row
                      key={item.key}
                      item={item}
                      index={index}
                      active={highlight === index}
                      onHover={setHighlight}
                      onSelect={go}
                    />
                  )
                })}
              </>
            )}

            {!loading && flat.length === 0 && (
              <div style={{ padding: '1.25rem 0.75rem', fontSize: '0.78rem', color: 'var(--text-muted)', textAlign: 'center' }}>
                No matches for “{query.trim()}”.
              </div>
            )}
          </div>

          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: '0.9rem',
              padding: '0.5rem 0.85rem',
              borderTop: '1px solid var(--color-border)',
              fontSize: '0.62rem',
              color: 'var(--text-muted)',
              fontFamily: 'var(--font-mono)',
            }}
          >
            <span>↑↓ navigate</span>
            <span>↵ open</span>
            <span>esc close</span>
            <span style={{ marginLeft: 'auto' }}>Ctrl/Cmd-K</span>
          </div>
        </Panel>
      </div>
    </div>
  )
}
