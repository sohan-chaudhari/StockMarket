import { Link } from 'react-router-dom'

/**
 * The shared shell for every auth page (Phase C).
 *
 * The reference had one 45-line `AuthLayout` used by all five auth pages; MF V1 hand-rolled a
 * container in each, which is exactly why sign-in, sign-up, forgot and reset did not look like the
 * same product. One shell is the whole fix.
 *
 * It deliberately does NOT wrap in `<Layout>` (the app chrome with nav and sidebar): a user who
 * cannot sign in must not be shown navigation they cannot use.
 */
export default function AuthLayout({ title, subtitle, children, footer, width = 'max-w-[26rem]' }) {
  // UI-15: the colours are tokens now, not literals repeated in five pages. `--color-bg-auth` is the
  // page's deliberately deeper surface (unchanged value); the card sits on the app's own deepest bg.
  return (
    <div
      className="flex min-h-screen flex-col items-center justify-center px-4 py-10"
      style={{ background: 'var(--color-bg-auth)' }}
    >
      <div className={`w-full ${width}`}>
        <div className="mb-7 text-center">
          <Link to="/" className="inline-flex items-center gap-2 no-underline">
            <img src="/leverage-icon.svg" alt="" aria-hidden="true" className="h-8 w-8" />
            <span
              className="text-[1.05rem] font-semibold tracking-[-0.01em]"
              style={{ color: 'var(--color-text-primary)' }}
            >
              Leverage
            </span>
          </Link>
          <p className="mt-2 text-[0.8rem]" style={{ color: 'var(--text-muted)' }}>
            Quantitative Mutual Fund Intelligence
          </p>
        </div>

        <div
          className="rounded-2xl border border-[rgba(148,163,184,0.14)] p-7"
          style={{ background: 'var(--color-bg-deeper)' }}
        >
          {title && (
            <h1
              className="text-[1.35rem] font-semibold tracking-[-0.01em]"
              style={{ color: 'var(--color-text-primary)' }}
            >
              {title}
            </h1>
          )}
          {subtitle && (
            <p className="mt-1.5 text-[0.85rem] leading-relaxed" style={{ color: 'var(--text-muted)' }}>
              {subtitle}
            </p>
          )}
          <div className={title || subtitle ? 'mt-6' : ''}>{children}</div>
        </div>

        {footer && (
          <div className="mt-5 text-center text-[0.8rem]" style={{ color: 'var(--text-muted)' }}>
            {footer}
          </div>
        )}
      </div>
    </div>
  )
}
