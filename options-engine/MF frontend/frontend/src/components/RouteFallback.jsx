import PageLoader from './ui/PageLoader'

/** Suspense fallback while a lazy route chunk loads — same loader as the page. */
export default function RouteFallback() {
  return <PageLoader label="Loading…" />
}
