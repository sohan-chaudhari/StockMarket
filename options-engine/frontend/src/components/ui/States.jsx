/**
 * Shared state primitives (CP-05 / IS-02 / IS-03).
 *
 * Why these exist: the audit counted **three loading vocabularies** (`LoadingSkeleton`
 * pulse bars, `ui/Skeleton` shimmer, plain "Loading…" text plus a full-screen boot
 * message), **three error patterns** (a global banner in `AnalyticsDashboard`, an
 * inline red string per section, and a reload card in `SectionErrorBoundary`) and
 * no empty state at all — sections either `return null` or print a bare "No data".
 * The reference has one of each, and they all live inside the shell.
 *
 * The rules encoded here:
 *  - **Skeleton is dimension-true.** A chart skeleton is chart-shaped; a metric
 *    skeleton is tile-shaped. A skeleton that changes height when the data lands
 *    is a layout jump, not a loading state.
 *  - **Empty is not a failure.** "Nothing to show yet" (no rows, no trades) never
 *    looks like an error, and never fabricates a `0`.
 *  - **Error states reassure.** Every failure says what failed, that nothing was
 *    changed, and offers exactly one retry.
 */
import { RefreshCw, Inbox, AlertTriangle } from 'lucide-react'
import { Button } from './Button'

/* ── Skeleton ─────────────────────────────────────────────────────────────── */
export function Skeleton({ variant = 'text', lines = 3, height, width = '100%', radius = '4px', style }) {
  const base = {
    background: 'linear-gradient(90deg, rgba(255,255,255,0.03) 25%, rgba(255,255,255,0.07) 50%, rgba(255,255,255,0.03) 75%)',
    backgroundSize: '200% 100%',
    animation: 'shimmer 1.6s ease-in-out infinite',
    borderRadius: radius,
    width,
  }

  if (variant === 'chart') {
    return (
      <div
        aria-hidden="true"
        style={{ ...base, height: height || '300px', borderRadius: radius, ...style }}
      />
    )
  }

  if (variant === 'card') {
    return (
      <div aria-hidden="true" style={{ ...base, height: height || '96px', ...style }} />
    )
  }

  // text: N stacked bars with a shorter last line, like real prose
  return (
    <div aria-hidden="true" style={{ display: 'flex', flexDirection: 'column', gap: '0.4rem', ...style }}>
      {Array.from({ length: lines }).map((_, i) => (
        <div
          key={i}
          style={{
            ...base,
            height: height || '0.7rem',
            width: i === lines - 1 ? '60%' : `${100 - i * 8}%`,
          }}
        />
      ))}
    </div>
  )
}

/* ── EmptyState ───────────────────────────────────────────────────────────── */
export function EmptyState({ title = 'Nothing to show yet', reason, hint, icon: Icon = Inbox, compact = false }) {
  return (
    <div
      role="status"
      style={{
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        justifyContent: 'center',
        gap: '0.35rem',
        padding: compact ? '1rem' : '1.75rem 1rem',
        textAlign: 'center',
        color: 'var(--text-muted)',
      }}
    >
      <Icon size={compact ? 16 : 20} strokeWidth={1.6} aria-hidden="true" style={{ opacity: 0.7 }} />
      <div style={{ fontSize: 'var(--type-body)', color: 'var(--text-secondary)', fontWeight: 500 }}>{title}</div>
      {reason ? <div style={{ fontSize: 'var(--type-micro)', maxWidth: '34rem', lineHeight: 1.5 }}>{reason}</div> : null}
      {hint ? <div style={{ fontSize: 'var(--type-micro)', opacity: 0.8 }}>{hint}</div> : null}
    </div>
  )
}

/* ── ErrorState ───────────────────────────────────────────────────────────── */
export function ErrorState({
  title = 'Could not load this panel',
  reason,
  onRetry,
  retryLabel = 'Retry',
  reassure = 'Nothing has been changed. Your positions and settings are untouched.',
  inline = true,
}) {
  return (
    <div
      role="alert"
      style={{
        display: 'flex',
        alignItems: inline ? 'center' : 'flex-start',
        justifyContent: 'space-between',
        gap: '0.75rem',
        flexWrap: 'wrap',
        padding: '0.7rem 0.85rem',
        borderRadius: 'var(--radius-sm)',
        background: 'rgba(232,145,145,0.08)',
        border: '1px solid rgba(232,145,145,0.28)',
      }}
    >
      <div style={{ display: 'flex', alignItems: 'flex-start', gap: '0.5rem', minWidth: 0 }}>
        <AlertTriangle size={15} strokeWidth={2} aria-hidden="true" style={{ color: 'var(--signal-bearish)', flexShrink: 0, marginTop: 1 }} />
        <div style={{ minWidth: 0 }}>
          <div style={{ fontSize: 'var(--type-sm)', color: 'var(--signal-bearish)', fontWeight: 600 }}>{title}</div>
          {reason ? (
            <div style={{ fontSize: 'var(--type-micro)', color: 'var(--text-secondary)', marginTop: '0.15rem', lineHeight: 1.5 }}>
              {reason}
            </div>
          ) : null}
          {reassure ? (
            <div style={{ fontSize: 'var(--type-micro)', color: 'var(--text-muted)', marginTop: '0.15rem' }}>
              {reassure}
            </div>
          ) : null}
        </div>
      </div>
      {onRetry ? (
        <Button variant="danger" size="sm" onClick={onRetry} style={{ flexShrink: 0 }}>
          <RefreshCw size={12} aria-hidden="true" />
          {retryLabel}
        </Button>
      ) : null}
    </div>
  )
}
