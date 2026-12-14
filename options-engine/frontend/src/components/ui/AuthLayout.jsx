import leverageLogo from '../../assets/Leverage_Horizontal_White.svg'

/**
 * Shared shell for every auth screen (login, signup, verify, forgot, reset).
 *
 * S5 (live audit 2026-10-30): the auth pages carried no brand at all — the logo
 * that ships in this very bundle only mounted inside `GlobalMarketHeader`, which
 * auth routes bypass — so the product's first impression was an unbranded "Sign
 * In" in a 380px card floating in a 1440x900 void.
 *
 * Above 900px the card now sits beside a brand panel that says what the product
 * is and what it does; below that the panel is dropped and the lockup moves into
 * the card, so a phone keeps the identity without losing vertical space.
 */
const CAPABILITIES = [
  'Greeks exposure, dealer positioning and flow for NIFTY, BANKNIFTY and FINNIFTY',
  'Volatility surface, strategy builder and a live options screener',
  'Paper-traded auto-execution with a documented safety-gate stack',
]

export default function AuthLayout({ title, subtitle, error, children }) {
  return (
    <div
      className="auth-shell"
      style={{
        minHeight: '100vh',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        gap: '4rem',
        background: 'var(--color-bg-deeper)',
        padding: '2rem 1rem',
      }}
    >
      {/* Brand panel — desktop only */}
      <aside
        className="auth-brand"
        aria-hidden="true"
        style={{
          flex: '0 1 420px',
          minWidth: 0,
          display: 'flex',
          flexDirection: 'column',
          gap: '1.5rem',
        }}
      >
        <img
          src={leverageLogo}
          alt=""
          style={{ height: 34, width: 'auto', display: 'block', alignSelf: 'flex-start' }}
        />
        <div>
          <p style={{
            fontFamily: 'var(--font-heading)',
            fontSize: '1.5rem',
            lineHeight: 1.3,
            fontWeight: 600,
            color: 'var(--color-text-primary)',
            margin: '0 0 0.6rem',
          }}>
            Institutional options analytics, Indian index derivatives.
          </p>
          <p style={{ fontSize: 'var(--type-body)', lineHeight: 1.6, color: 'var(--color-text-secondary)', margin: 0 }}>
            One workspace for dealer gamma, flow and volatility — with the risk
            gates written down, not implied.
          </p>
        </div>
        <ul style={{ margin: 0, padding: 0, listStyle: 'none', display: 'flex', flexDirection: 'column', gap: '0.7rem' }}>
          {CAPABILITIES.map((line) => (
            <li key={line} style={{ display: 'flex', gap: '0.55rem', alignItems: 'flex-start', fontSize: 'var(--type-sm)', lineHeight: 1.5, color: 'var(--color-text-secondary)' }}>
              <span aria-hidden="true" style={{ color: 'var(--color-accent-blue)', lineHeight: 1.5 }}>—</span>
              <span>{line}</span>
            </li>
          ))}
        </ul>
      </aside>

      <div className="glass-panel panel panel--auth" style={{ width: '380px', maxWidth: '100%', flex: '0 0 auto' }}>
        {/* The lockup lives here only below 900px, where the panel is hidden. */}
        <img
          className="auth-lockup-inline"
          src={leverageLogo}
          alt="LEVERAGE"
          style={{ height: 26, width: 'auto', display: 'none', marginBottom: '1.25rem' }}
        />
        {/* SH-02: the auth card's title *is* the page title. It was an <h2> in a
            page with no <h1> at all, so a screen-reader user got a subheading
            with no parent. Same size/weight, so this is a semantics-only change. */}
        <h1 style={{
          fontFamily: 'var(--font-heading)',
          fontSize: '1.4rem',
          fontWeight: 600,
          lineHeight: 1.2,
          color: 'var(--color-text-primary)',
          margin: '0 0 0.25rem',
        }}>{title}</h1>
        {subtitle && (
          <p style={{
            fontSize: 'var(--type-sm)',
            color: 'var(--color-text-secondary)',
            marginBottom: '2rem',
          }}>{subtitle}</p>
        )}
        {error && (
          <div style={{
            background: 'rgba(232,145,145,0.10)',
            border: '1px solid rgba(232,145,145,0.22)',
            borderRadius: '8px',
            padding: '0.6rem 0.8rem',
            fontSize: 'var(--type-sm)',
            color: 'var(--color-negative)',
            marginBottom: '1rem',
          }}>{error}</div>
        )}
        {children}
        {/* Footer. Deliberately not links: there are no /terms or /privacy routes,
            and a dead legal link is worse than an honest line. Replace the text
            with real anchors once those documents exist. */}
        <p style={{
          marginTop: '1.75rem',
          paddingTop: '1rem',
          borderTop: '1px solid var(--color-border)',
          fontSize: 'var(--type-micro)',
          lineHeight: 1.6,
          color: 'var(--text-muted)',
          textAlign: 'center',
        }}>
          LEVERAGE Options Analytics · Paper-trading research platform · Not investment advice
        </p>
      </div>
    </div>
  )
}
