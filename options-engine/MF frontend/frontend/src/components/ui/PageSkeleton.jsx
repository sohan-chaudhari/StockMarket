import Layout from '../Layout'
import Skeleton from './Skeleton'

/**
 * PageSkeleton — the shell-preserving page loading state (UX-009).
 *
 * The audit found that ~15 routes returned `PageLoader`, a **fixed full-viewport overlay**, from
 * *outside* `<Layout>`. That unmounted the navigation and footer and replaced the whole app with a
 * spinner, so every load looked like the app had crashed and the user could not navigate away
 * mid-load. `PageSkeleton` renders **inside** the shell: the nav stays, the content area shows a
 * skeleton shaped like the content that is coming, and nothing is destroyed.
 *
 * `embedded` is for callers that already render their own shell (the Portfolio tabs) — it drops the
 * `Layout` wrapper and scopes the skeleton to a bordered panel.
 */
export default function PageSkeleton({ label, lines = 6, embedded = false, variant = 'text' }) {
  const body = (
    <div className="rounded-lg border p-4" style={{ borderColor: 'rgba(148,163,184,0.12)' }}>
      <span className="sr-only" role="status" aria-live="polite">{label || 'Loading…'}</span>
      <Skeleton lines={lines} variant={variant} className="mt-1" />
    </div>
  )

  if (embedded) return body

  return (
    <Layout>
      <div className="w-full">{body}</div>
    </Layout>
  )
}
