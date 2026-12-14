import { useEffect, useRef, useState } from 'react'
import { Link, useNavigate, useLocation } from 'react-router-dom'
import { ArrowLeft, CaretDown, List, MagnifyingGlass, X } from './icons'
// Imported from the module, not the `ui` barrel: the barrel pulls in Dialog, Skeleton, ErrorState and
// every other primitive, and `Layout` is in the entry chunk (the same reason `PageSkeleton` is
// deliberately excluded from the barrel).
import { Button } from './ui/Button'
import { useAuth } from '../context/AuthContext'
import { clearAccessToken } from '../lib/tokenStore'
import DeleteAccountDialog from './auth/DeleteAccountDialog'
import CommandPalette, { PAGE_JUMPS } from './CommandPalette'
import AssistantLauncher from './assistant/AssistantLauncher'

const GROUP_ORDER = ['Screen', 'Plan', 'Diagnose', 'Research']
const NAV_GROUPS = GROUP_ORDER.map((group) => ({
  group,
  links: PAGE_JUMPS.filter((p) => p.group === group),
}))

// Pages that are not "drilled into" — no contextual back button.
const NO_BACK_ROUTES = ['/dashboard', '/login', '/register']
// UI-16: pages that carry their own Breadcrumbs must not ALSO get a contextual back button — Fund
// Detail and AMC showed both, which is two competing navigation controls for one page.
const NO_BACK_PREFIXES = ['/funds', '/amc']
// Full-height tool screens that use the whole viewport (no page footer).
const NO_FOOTER_ROUTES = ['/screener']

/**
 * Layout families (UI-05). The **shell owns the content boundary**; a page must never add its own
 * page-level width. Before this, `Layout` carried the only boundary (1480px) and six pages silently
 * overrode it with five more, which is why equivalent pages did not line up.
 *
 * A family is chosen by *task*, so a dense data workspace and a prose page are allowed to differ —
 * deliberately, and in one place.
 */
const LAYOUT_FAMILIES = [
  ['/screener', 'workspace'],     // full width; the tool owns its own scroll region
  ['/methodology', 'prose'],      // long-form reading
  ['/system-health', 'utility'],  // single-purpose screen
]

function layoutFamily(pathname) {
  const hit = LAYOUT_FAMILIES.find(
    ([prefix]) => pathname === prefix || pathname.startsWith(`${prefix}/`),
  )
  return hit ? hit[1] : 'analytical'
}

export default function Layout({ children, dataAsOf = 'latest available' }) {
  const { user, logout } = useAuth()
  const navigate = useNavigate()
  const { pathname } = useLocation()
  const family = layoutFamily(pathname)

  const [openGroup, setOpenGroup] = useState(null)
  const [drawerOpen, setDrawerOpen] = useState(false)
  const [paletteOpen, setPaletteOpen] = useState(false)
  const [assistantOpen, setAssistantOpen] = useState(false)
  const [assistantSignal, setAssistantSignal] = useState(0)
  const navRef = useRef(null)
  const drawerRef = useRef(null)
  const userMenuRef = useRef(null)
  const [userMenuOpen, setUserMenuOpen] = useState(false)
  const [deleteOpen, setDeleteOpen] = useState(false)

  // Close the account menu on an outside click or Escape, like every other menu in the app.
  useEffect(() => {
    if (!userMenuOpen) return undefined
    const onClick = (e) => {
      if (!userMenuRef.current?.contains(e.target)) setUserMenuOpen(false)
    }
    const onKey = (e) => { if (e.key === 'Escape') setUserMenuOpen(false) }
    document.addEventListener('mousedown', onClick)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onClick)
      document.removeEventListener('keydown', onKey)
    }
  }, [userMenuOpen])

  const handleLogout = () => {
    setDrawerOpen(false)
    logout()
    navigate('/login')
  }

  const isActive = (to) => pathname === to || (to !== '/dashboard' && pathname.startsWith(to))

  useEffect(() => {
    setOpenGroup(null)
    setDrawerOpen(false)
  }, [pathname])

  // External pages can ask the assistant to open (e.g. Fund Detail's
  // "Ask about this fund"). The panel scopes to the fund via the route context.
  useEffect(() => {
    const onAsk = () => {
      setAssistantSignal((s) => s + 1)
      setAssistantOpen(true)
    }
    window.addEventListener('leverage:assistant-open', onAsk)
    return () => window.removeEventListener('leverage:assistant-open', onAsk)
  }, [])

  useEffect(() => {
    const onDocDown = (e) => {
      if (navRef.current && !navRef.current.contains(e.target)) setOpenGroup(null)
    }
    document.addEventListener('mousedown', onDocDown)
    return () => document.removeEventListener('mousedown', onDocDown)
  }, [])

  useEffect(() => {
    const locked = drawerOpen || paletteOpen
    document.body.style.overflow = locked ? 'hidden' : ''
    return () => { document.body.style.overflow = '' }
  }, [drawerOpen, paletteOpen])

  // Mobile drawer: keep focus inside, close on Escape, restore focus on close.
  useEffect(() => {
    if (!drawerOpen) return
    const node = drawerRef.current
    if (!node) return
    const previouslyFocused = document.activeElement
    const FOCUSABLE = 'a[href], button:not([disabled]), input, select, textarea, [tabindex]:not([tabindex="-1"])'
    const getFocusable = () =>
      Array.from(node.querySelectorAll(FOCUSABLE)).filter((el) => el.offsetParent !== null)

    node.focus()

    const onKeyDown = (e) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        setDrawerOpen(false)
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
  }, [drawerOpen])

  return (
    <div style={{ minHeight: '100vh', background: 'var(--color-bg-deeper)' }}>
      <div className={`app-content${assistantOpen ? ' app-content--assistant' : ''}`}>
      <nav
        style={{
          background: 'linear-gradient(180deg, rgba(19,19,19,0.97) 0%, rgba(10,10,10,0.98) 100%)',
          backdropFilter: 'blur(12px)',
          WebkitBackdropFilter: 'blur(12px)',
          borderBottom: '1px solid var(--color-border)',
          padding: '0 1.5rem',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          height: '70px',
          position: 'sticky',
          top: 0,
          zIndex: 'var(--z-nav)',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: '1.5rem', minWidth: 0 }}>
          <Link to="/dashboard" style={{ textDecoration: 'none', flexShrink: 0, display: 'flex', alignItems: 'center' }}>
            <img src="/leverage-logo.svg" alt="Leverage" style={{ height: 46, display: 'block' }} />
          </Link>

          {/* Desktop grouped navigation */}
          <div ref={navRef} className="hidden lg:flex" style={{ alignItems: 'center', gap: '0.25rem' }}>
            {NAV_GROUPS.map(({ group, links }) => {
              const groupActive = links.some((l) => isActive(l.to))
              const isOpen = openGroup === group
              return (
                <div
                  key={group}
                  style={{ position: 'relative' }}
                  onMouseEnter={() => setOpenGroup(group)}
                  onMouseLeave={() => setOpenGroup((g) => (g === group ? null : g))}
                >
                  <button
                    type="button"
                    aria-haspopup="true"
                    aria-expanded={isOpen}
                    onClick={() => setOpenGroup((g) => (g === group ? null : group))}
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: '0.3rem',
                      fontSize: '0.8rem',
                      fontWeight: 500,
                      padding: '0.35rem 0.7rem',
                      borderRadius: '8px',
                      cursor: 'pointer',
                      border: `1px solid ${groupActive || isOpen ? 'rgba(74,127,179,0.25)' : 'transparent'}`,
                      color: groupActive ? 'var(--color-accent-blue)' : isOpen ? 'var(--color-text-primary)' : 'var(--color-text-secondary)',
                      background: groupActive || isOpen ? 'rgba(74,127,179,0.10)' : 'transparent',
                      fontFamily: 'var(--font-body)',
                      transition: 'all 0.15s',
                    }}
                  >
                    {group}
                    <CaretDown
                      size={13}
                      style={{
                        transition: 'transform 0.15s',
                        transform: isOpen ? 'rotate(180deg)' : 'none',
                        opacity: 0.7,
                      }}
                    />
                  </button>

                  {isOpen && (
                    <div style={{ position: 'absolute', top: '100%', left: 0, paddingTop: '8px', zIndex: 'var(--z-header-menu)' }}>
                      <div
                        style={{
                          minWidth: '248px',
                          background: 'var(--color-bg-secondary)',
                          border: '1px solid var(--color-border)',
                          borderTop: '2px solid rgba(74,127,179,0.4)',
                          borderRadius: 'var(--radius-md)',
                          boxShadow: 'var(--shadow-md)',
                          padding: '6px',
                        }}
                      >
                        {links.map(({ to, label, icon: Icon, description }) => {
                          const active = isActive(to)
                          return (
                            <Link
                              key={to}
                              to={to}
                              style={{
                                display: 'flex',
                                alignItems: 'center',
                                gap: '0.6rem',
                                padding: '0.5rem 0.6rem',
                                borderRadius: '8px',
                                textDecoration: 'none',
                                background: active ? 'rgba(74,127,179,0.12)' : 'transparent',
                              }}
                              onMouseEnter={(e) => { if (!active) e.currentTarget.style.background = 'rgba(255,255,255,0.04)' }}
                              onMouseLeave={(e) => { if (!active) e.currentTarget.style.background = 'transparent' }}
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
                                {Icon ? <Icon size={14} /> : null}
                              </span>
                              <span style={{ minWidth: 0 }}>
                                <span
                                  style={{
                                    display: 'block',
                                    fontSize: '0.8rem',
                                    fontWeight: 500,
                                    color: active ? 'var(--color-accent-blue)' : 'var(--color-text-primary)',
                                  }}
                                >
                                  {label}
                                </span>
                                {description && (
                                  <span style={{ display: 'block', fontSize: '0.68rem', color: 'var(--text-muted)' }}>
                                    {description}
                                  </span>
                                )}
                              </span>
                            </Link>
                          )
                        })}
                      </div>
                    </div>
                  )}
                </div>
              )
            })}
          </div>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem', flexShrink: 0 }}>
          <button
            type="button"
            onClick={() => setPaletteOpen(true)}
            aria-label="Open command palette"
            className="hidden md:flex"
            style={{
              alignItems: 'center',
              gap: '0.5rem',
              background: 'rgba(255,255,255,0.03)',
              border: '1px solid var(--color-border)',
              borderRadius: '8px',
              padding: '0.35rem 0.6rem',
              color: 'var(--color-text-secondary)',
              fontSize: '0.75rem',
              cursor: 'pointer',
            }}
          >
            <MagnifyingGlass size={14} />
            <span>Search…</span>
            <kbd
              style={{
                fontFamily: 'var(--font-mono)',
                fontSize: '0.6rem',
                color: 'var(--text-muted)',
                border: '1px solid var(--color-border)',
                borderRadius: '4px',
                padding: '0 0.3rem',
              }}
            >
              Ctrl K
            </kbd>
          </button>

          <button
            type="button"
            onClick={() => setPaletteOpen(true)}
            aria-label="Open command palette"
            className="flex md:hidden"
            style={{
              alignItems: 'center',
              justifyContent: 'center',
              width: '32px',
              height: '32px',
              background: 'rgba(255,255,255,0.03)',
              border: '1px solid var(--color-border)',
              borderRadius: '8px',
              color: 'var(--color-text-secondary)',
              cursor: 'pointer',
            }}
          >
            <MagnifyingGlass size={16} />
          </button>

          {/* User menu: an icon in the top right, with sign out AND delete account.
              Delete was previously only reachable from the Profile page, which a user who has not
              set up their account yet may never visit. */}
          <div className="relative" ref={userMenuRef}>
            <button
              type="button"
              onClick={() => setUserMenuOpen((v) => !v)}
              aria-label="Account menu"
              aria-haspopup="menu"
              aria-expanded={userMenuOpen}
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                width: '32px',
                height: '32px',
                background: 'rgba(255,255,255,0.03)',
                border: '1px solid var(--color-border)',
                borderRadius: '999px',
                color: 'var(--color-text-secondary)',
                fontSize: '0.78rem',
                fontWeight: 600,
                cursor: 'pointer',
                fontFamily: 'var(--font-mono)',
              }}
            >
              {(user?.email || '?').slice(0, 1).toUpperCase()}
            </button>

            {userMenuOpen && (
              <div
                role="menu"
                style={{
                  position: 'absolute',
                  top: 'calc(100% + 8px)',
                  right: 0,
                  minWidth: '230px',
                  background: '#0A0A0A',
                  border: '1px solid var(--color-border)',
                  borderRadius: '10px',
                  padding: '0.4rem',
                  zIndex: 'var(--z-toast)',
                  boxShadow: '0 12px 32px rgba(0,0,0,0.55)',
                }}
              >
                <div
                  style={{
                    padding: '0.55rem 0.7rem',
                    fontSize: '0.72rem',
                    color: 'var(--color-text-secondary)',
                    fontFamily: 'var(--font-mono)',
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    whiteSpace: 'nowrap',
                    borderBottom: '1px solid var(--color-border)',
                    marginBottom: '0.35rem',
                  }}
                >
                  {user?.email || 'Signed in'}
                </div>

                <button
                  role="menuitem"
                  onClick={() => { setUserMenuOpen(false); handleLogout() }}
                  style={{
                    display: 'block', width: '100%', textAlign: 'left',
                    padding: '0.5rem 0.7rem', background: 'transparent', border: 'none',
                    borderRadius: '6px', color: 'var(--color-text-primary)',
                    fontSize: '0.8rem', cursor: 'pointer', fontFamily: 'var(--font-body)',
                  }}
                >
                  Sign out
                </button>

                <button
                  role="menuitem"
                  onClick={() => { setUserMenuOpen(false); setDeleteOpen(true) }}
                  style={{
                    display: 'block', width: '100%', textAlign: 'left',
                    padding: '0.5rem 0.7rem', background: 'transparent', border: 'none',
                    borderRadius: '6px', color: '#E89191',
                    fontSize: '0.8rem', cursor: 'pointer', fontFamily: 'var(--font-body)',
                  }}
                >
                  Delete account
                </button>
              </div>
            )}
          </div>

          <button
            type="button"
            onClick={() => setDrawerOpen(true)}
            aria-label="Open navigation menu"
            className="flex lg:hidden"
            style={{
              alignItems: 'center',
              justifyContent: 'center',
              width: '32px',
              height: '32px',
              background: 'rgba(255,255,255,0.03)',
              border: '1px solid var(--color-border)',
              borderRadius: '8px',
              color: 'var(--color-text-primary)',
              cursor: 'pointer',
            }}
          >
            <List size={18} />
          </button>
        </div>
      </nav>

      {/* Mobile drawer */}
      {drawerOpen && (
        <div className="lg:hidden" style={{ position: 'fixed', inset: 0, zIndex: 'var(--z-drawer)' }}>
          <div
            onClick={() => setDrawerOpen(false)}
            style={{ position: 'absolute', inset: 0, background: 'rgba(5,5,5,0.6)', backdropFilter: 'blur(3px)' }}
          />
          <aside
            ref={drawerRef}
            role="dialog"
            aria-modal="true"
            aria-label="Navigation menu"
            tabIndex={-1}
            style={{
              position: 'absolute',
              left: 0,
              top: 0,
              height: '100%',
              width: '288px',
              maxWidth: '85vw',
              overflowY: 'auto',
              background: 'var(--color-bg-primary)',
              borderRight: '1px solid var(--color-border)',
              boxShadow: 'var(--shadow-lg)',
              display: 'flex',
              flexDirection: 'column',
              outline: 'none',
            }}
          >
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                padding: '0.85rem 1rem',
                borderBottom: '1px solid var(--color-border)',
              }}
            >
              <Link to="/dashboard" style={{ textDecoration: 'none' }}>
                <img src="/leverage-logo.svg" alt="Leverage" style={{ height: 36, display: 'block' }} />
              </Link>
              <button
                type="button"
                onClick={() => setDrawerOpen(false)}
                aria-label="Close navigation menu"
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  width: '30px',
                  height: '30px',
                  background: 'rgba(255,255,255,0.03)',
                  border: '1px solid var(--color-border)',
                  borderRadius: '8px',
                  color: 'var(--color-text-secondary)',
                  cursor: 'pointer',
                }}
              >
                <X size={16} />
              </button>
            </div>

            <div style={{ flex: 1, padding: '0.75rem 0.6rem' }}>
              {NAV_GROUPS.map(({ group, links }) => (
                <div key={group} style={{ marginBottom: '0.75rem' }}>
                  <div
                    style={{
                      padding: '0.4rem 0.6rem',
                      fontSize: '0.6rem',
                      fontWeight: 600,
                      letterSpacing: '0.08em',
                      textTransform: 'uppercase',
                      color: 'var(--color-text-secondary)',
                    }}
                  >
                    {group}
                  </div>
                  {links.map(({ to, label, icon: Icon }) => {
                    const active = isActive(to)
                    return (
                      <Link
                        key={to}
                        to={to}
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          gap: '0.6rem',
                          padding: '0.55rem 0.6rem',
                          borderRadius: '8px',
                          textDecoration: 'none',
                          fontSize: '0.82rem',
                          fontWeight: 500,
                          color: active ? 'var(--color-accent-blue)' : 'var(--color-text-primary)',
                          background: active ? 'rgba(74,127,179,0.12)' : 'transparent',
                        }}
                      >
                        {Icon ? <Icon size={16} /> : null}
                        {label}
                      </Link>
                    )
                  })}
                </div>
              ))}
            </div>

            <div style={{ padding: '0.85rem 1rem', borderTop: '1px solid var(--color-border)' }}>
              {user?.email && (
                <div
                  style={{
                    fontSize: '0.72rem',
                    color: 'var(--color-text-secondary)',
                    fontFamily: 'var(--font-mono)',
                    marginBottom: '0.6rem',
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    whiteSpace: 'nowrap',
                  }}
                >
                  {user.email}
                </div>
              )}
              <Button
                onClick={handleLogout}
                size="md"
                className="w-full justify-center"
              >
                Sign out
              </Button>
            </div>
          </aside>
        </div>
      )}

      {/* Account deletion is reachable from the header menu, not only the Profile page - a user
          who has not set up their account yet may never visit Profile. */}
      <DeleteAccountDialog
        open={deleteOpen}
        onClose={() => setDeleteOpen(false)}
        onDeleted={() => {
          // The server already ended every session and cleared the httpOnly refresh cookie. Drop
          // the in-memory access token, and the cached assistant transcript — that belongs to the
          // account that just left.
          //
          // NOT `localStorage.clear()`: that also destroyed unrelated UI preferences (saved views,
          // screener prefs), which have nothing to do with the deleted account.
          clearAccessToken()
          try { localStorage.removeItem('leveraged.assistant_chat') } catch { /* ignore */ }
          window.location.href = '/login?deleted=1'
        }}
      />

      {/* UI-05: the shell owns the boundary. The family modifier supplies max-width; the page must
          not add its own page-level width. */}
      <main className={`page page--${family}`}>
        {!NO_BACK_ROUTES.includes(pathname)
          && !NO_BACK_PREFIXES.some((p) => pathname.startsWith(p))
          && (
          <button
            type="button"
            className="back-button"
            aria-label="Go back to the previous page"
            onClick={() => (window.history.length > 1 ? navigate(-1) : navigate('/dashboard'))}
          >
            <ArrowLeft size={15} aria-hidden="true" />
            Back
          </button>
        )}
        {children}
      </main>

      {!NO_FOOTER_ROUTES.includes(pathname) && (
        // UI-29: the footer used `maxWidth: 1400px` inside a 1480px page, so their edges never lined
        // up. It now takes the SAME family modifier as <main>. (`--color-text-muted` was also
        // undefined here — a real bug of the same class as the nine in index.css — so the footers
        // were silently inheriting their colour.)
        <footer className={`page-footer page--${family}`} style={{
          borderTop: '1px solid var(--color-border)',
          fontSize: '0.7rem',
          color: 'var(--text-muted)',
          textAlign: 'center',
        }}>
          Data as of {dataAsOf} · Sources: AMFI, NSE TRI, fund disclosures ·{' '}
          <Link
            to="/methodology"
            title="Every figure is reproducible from stored NAV and disclosure data. Missing facts are shown as 'Data unavailable' with a reason."
            style={{ color: 'var(--color-text-secondary)', textDecoration: 'underline' }}
          >
            Methodology
          </Link>
        </footer>
      )}
      </div>

      <AssistantLauncher onOpenChange={setAssistantOpen} openSignal={assistantSignal} />

      <CommandPalette
        open={paletteOpen}
        onOpen={() => setPaletteOpen(true)}
        onClose={() => setPaletteOpen(false)}
      />
    </div>
  )
}
