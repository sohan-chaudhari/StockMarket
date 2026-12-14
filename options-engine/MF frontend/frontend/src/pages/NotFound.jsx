import { Link, useLocation } from 'react-router-dom'

/**
 * 404 — an unknown path.
 *
 * What this replaces: `path="*"` redirected to `/login`. That is worse than a 404 for two reasons.
 * A mistyped or stale URL looked like **being signed out**, so the user signed in again and landed
 * somewhere unexpected rather than being told the link was wrong. And a redirect hides the fact
 * that something is broken — a bad link in an email is invisible if it silently lands on a login
 * page.
 *
 * It deliberately does NOT say "the page you are looking for does not exist" as though the user
 * mistyped. Most people arrive here from a stale bookmark or a truncated link, and the useful thing
 * is a way forward.
 */
export default function NotFound() {
  const { pathname } = useLocation()

  return (
    <div
      style={{
        minHeight: '100vh',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: '1.5rem',
      }}
    >
      <div
        style={{
          maxWidth: '480px',
          width: '100%',
          padding: '1.75rem',
          background: 'var(--color-bg-primary)',
          border: '1px solid var(--color-border)',
          borderRadius: '12px',
          textAlign: 'center',
        }}
      >
        <div
          style={{
            fontFamily: 'var(--font-mono)',
            fontSize: '2.25rem',
            fontWeight: 700,
            color: 'var(--text-muted)',
            lineHeight: 1,
          }}
        >
          404
        </div>

        <h1
          style={{
            fontSize: '1.05rem',
            fontWeight: 700,
            color: 'var(--color-text-primary)',
            margin: '0.75rem 0 0',
          }}
        >
          That page is not here
        </h1>

        <p style={{ fontSize: '0.82rem', color: 'var(--color-text-secondary)', margin: '0.5rem 0 0' }}>
          The link may be out of date, or the page may have moved.
        </p>

        {/* The path is shown so a user can see WHAT was wrong — usually a truncated link. */}
        <p
          style={{
            fontFamily: 'var(--font-mono)',
            fontSize: '0.72rem',
            color: 'var(--text-muted)',
            background: 'rgba(255,255,255,0.03)',
            border: '1px solid var(--color-border)',
            borderRadius: '6px',
            padding: '0.5rem 0.75rem',
            margin: '1rem 0 0',
            overflowX: 'auto',
            whiteSpace: 'nowrap',
          }}
        >
          {pathname}
        </p>

        <div
          style={{
            display: 'flex',
            gap: '0.75rem',
            marginTop: '1.25rem',
            justifyContent: 'center',
          }}
        >
          <Link
            to="/dashboard"
            style={{
              background: 'var(--color-accent)',
              color: '#05070D',
              fontSize: '0.825rem',
              fontWeight: 600,
              padding: '0.5rem 1.25rem',
              borderRadius: '8px',
              textDecoration: 'none',
            }}
          >
            Go to dashboard
          </Link>
          <Link
            to="/screener"
            style={{
              background: 'rgba(255,255,255,0.04)',
              border: '1px solid var(--color-border)',
              color: 'var(--color-text-secondary)',
              fontSize: '0.825rem',
              fontWeight: 500,
              padding: '0.5rem 1.25rem',
              borderRadius: '8px',
              textDecoration: 'none',
            }}
          >
            Browse funds
          </Link>
        </div>
      </div>
    </div>
  )
}
