import { lazy, Suspense, useEffect, useMemo, useState, useSyncExternalStore } from 'react'
import { useLocation } from 'react-router-dom'
import Loader from '../ui/Loader'
import { Button } from '../ui/Button'
import ErrorBoundary from '../ErrorBoundary'
import { subscribeCompareContext, getCompareContext } from '../../lib/compareContext'
import { subscribeRecommendContext, getRecommendContext } from '../../lib/recommendContext'
import { subscribePortfolioContext, getPortfolioContext } from '../../lib/portfolioContext'

const AssistantPanel = lazy(() => import('./AssistantPanel'))

const HIDDEN_ROUTES = ['/login', '/register']

function usePageContext(pathname) {
  return useMemo(() => {
    const context = { route: pathname || '/' }
    const fundMatch = /^\/funds\/([^/?#]+)/.exec(pathname || '')
    if (fundMatch) {
      context.entity = { type: 'fund', scheme_code: decodeURIComponent(fundMatch[1]) }
      return context
    }
    const amcMatch = /^\/amc\/([^/?#]+)/.exec(pathname || '')
    if (amcMatch) {
      context.entity = { type: 'amc', id: decodeURIComponent(amcMatch[1]) }
      return context
    }
    return context
  }, [pathname])
}

export default function AssistantLauncher({ onOpenChange, openSignal = 0 }) {
  const { pathname } = useLocation()
  const [open, setOpen] = useState(false)
  const baseContext = usePageContext(pathname)
  // What the Compare page currently has on screen (published via a tiny store,
  // since the launcher is an ancestor of the page).
  const compare = useSyncExternalStore(subscribeCompareContext, getCompareContext)
  // What the Recommendations page currently has on screen (same pattern).
  const recommend = useSyncExternalStore(subscribeRecommendContext, getRecommendContext)
  // What the Holdings page currently has on screen (same pointer-only pattern).
  const portfolio = useSyncExternalStore(subscribePortfolioContext, getPortfolioContext)

  const context = useMemo(() => {
    if (pathname === '/compare' && compare) {
      return {
        route: '/compare',
        entity: {
          type: 'compare',
          scheme_codes: compare.schemeCodes,
          names: compare.names,
          as_of: compare.as_of,
          questions: compare.questions,
        },
      }
    }
    if (pathname.startsWith('/recommendations') && recommend) {
      return {
        route: pathname,
        entity: {
          type: 'recommendation',
          session_id: recommend.sessionId,
          n_funds: recommend.nFunds,
          strategy_index: recommend.strategyIndex,
          questions: recommend.questions,
        },
      }
    }
    // UX-039: `/portfolio/holdings` is a redirect, so this branch was unreachable and the
    // holdings-scoped assistant context never activated. It now matches the real route.
    if ((pathname.startsWith('/portfolio') || pathname.startsWith('/portfolio/holdings')) && portfolio) {
      return {
        route: pathname,
        entity: { type: 'portfolio', questions: portfolio.questions },
      }
    }
    return baseContext
  }, [pathname, baseContext, compare, recommend, portfolio])

  useEffect(() => {
    if (openSignal > 0) {
      setOpen(true)
      onOpenChange?.(true)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openSignal])

  const openPanel = () => {
    setOpen(true)
    onOpenChange?.(true)
  }
  const closePanel = () => {
    setOpen(false)
    onOpenChange?.(false)
  }

  if (HIDDEN_ROUTES.includes(pathname)) return null

  return (
    <>
      <button
        type="button"
        className="assistant-launcher"
        aria-label="Open AI assistant"
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={openPanel}
      >
        <img src="/leverage-ai.svg" alt="" aria-hidden="true" className="assistant-launcher-icon" />
      </button>

      {open && (
        <ErrorBoundary
          fallback={(error, reset) => (
            <div className="assistant-overlay" role="alert">
              <div className="assistant-panel" style={{ maxWidth: 420, padding: '1.25rem' }}>
                <div className="text-[0.7rem] font-semibold uppercase tracking-wide text-[#E89191]">Assistant unavailable</div>
                <p className="mt-1 text-[0.8rem] text-[#94A3B8]">
                  The assistant hit an error, but the page you are on is unaffected.
                </p>
                <div className="mt-3 flex gap-2">
                  <Button variant="primary" size="md" onClick={reset}>Try again</Button>
                  <Button size="md" onClick={closePanel}>Close</Button>
                </div>
              </div>
            </div>
          )}
        >
          <Suspense
            fallback={
              <div className="assistant-overlay" role="status" aria-label="Loading AI assistant">
                <div className="assistant-panel assistant-panel--loading">
                  <Loader size={36} label="Loading assistant…" showLabel />
                </div>
              </div>
            }
          >
            <AssistantPanel open={open} context={context} onClose={closePanel} />
          </Suspense>
        </ErrorBoundary>
      )}
    </>
  )
}
