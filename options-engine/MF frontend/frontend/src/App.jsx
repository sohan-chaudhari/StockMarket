import { lazy, Suspense, useEffect, useRef } from 'react'
import { BrowserRouter, Routes, Route, Navigate, useLocation, useNavigationType } from 'react-router-dom'
import { AuthProvider } from './context/AuthContext'
import PrivateRoute from './components/PrivateRoute'
import RouteFallback from './components/RouteFallback'
import ErrorBoundary from './components/ErrorBoundary'

const Login = lazy(() => import('./pages/Login'))
const Register = lazy(() => import('./pages/Register'))
const Onboarding = lazy(() => import('./pages/Onboarding'))
const Dashboard = lazy(() => import('./pages/Dashboard'))
const FundDetail = lazy(() => import('./pages/FundDetail'))
const Amc = lazy(() => import('./pages/Amc'))
const Recommendations = lazy(() => import('./pages/Recommendations'))
const Screener = lazy(() => import('./pages/Screener'))
const CompareFunds = lazy(() => import('./pages/CompareFunds'))
const GoalPlanner = lazy(() => import('./pages/GoalPlanner'))
const Goals = lazy(() => import('./pages/Goals'))
const Profile = lazy(() => import('./pages/Profile'))
const SIPTools = lazy(() => import('./pages/SIPTools'))
const Portfolio = lazy(() => import('./pages/Portfolio'))
const PortfolioXray = lazy(() => import('./pages/PortfolioXray'))
const PortfolioHistory = lazy(() => import('./pages/PortfolioHistory'))
const WatchlistAlerts = lazy(() => import('./pages/WatchlistAlerts'))
const SystemHealth = lazy(() => import('./pages/SystemHealth'))
const EnsembleModel = lazy(() => import('./pages/EnsembleModel'))
const ModelHealth = lazy(() => import('./pages/ModelHealth'))
const Backtest = lazy(() => import('./pages/Backtest'))
const Methodology = lazy(() => import('./pages/Methodology'))
const ForgotPassword = lazy(() => import('./pages/ForgotPassword'))
const ResetPassword = lazy(() => import('./pages/ResetPassword'))
const VerifyEmail = lazy(() => import('./pages/VerifyEmail'))
const NotFound = lazy(() => import('./pages/NotFound'))

/**
 * ScrollRestoration (UX-011) — nothing restored or reset scroll before. Returning from a fund
 * detail left the viewport wherever the previous page happened to end, and opening a new route did
 * not start at the top. A new navigation now starts at the top; back/forward returns the user to
 * the offset they left.
 */
function ScrollRestoration() {
  const { pathname } = useLocation()
  const navType = useNavigationType()
  const positions = useRef(new Map())
  const previous = useRef(null)

  useEffect(() => {
    if (previous.current) positions.current.set(previous.current, window.scrollY)
    previous.current = pathname
    if (navType === 'POP') {
      const y = positions.current.get(pathname) || 0
      requestAnimationFrame(() => window.scrollTo(0, y))
    } else {
      window.scrollTo(0, 0)
    }
    // UX-041: let the RUM time this route from navigation to the first painted frame.
    const raf = requestAnimationFrame(() => {
      try {
        window.dispatchEvent(new Event('mfv1:route-rendered'))
      } catch {
        /* telemetry must never break navigation */
      }
    })
    return () => cancelAnimationFrame(raf)
  }, [pathname, navType])

  return null
}

/**
 * RouteBoundary — scopes a render error to the current route so a single page
 * can never blank the whole app (the boundary resets on navigation).
 *
 * UX-012: the key is the **route group**, not the exact pathname. Keying on the exact path
 * remounted the entire subtree — including `<Layout>`, which is rendered inside each page — on a
 * param-only change like `/funds/A` → `/funds/B`, destroying state React could otherwise reconcile
 * and closing the assistant panel. The reset-on-leaving-an-area behaviour is preserved.
 */
function RouteBoundary({ children }) {
  const { pathname } = useLocation()
  const group = `/${pathname.split('/')[1] || ''}`
  return <ErrorBoundary key={group}>{children}</ErrorBoundary>
}

export default function App() {
  return (
    <BrowserRouter>
      <AuthProvider>
        <ScrollRestoration />
        <RouteBoundary>
          <Suspense fallback={<RouteFallback />}>
            <Routes>
            <Route path="/login" element={<Login />} />
            <Route path="/register" element={<Register />} />
            {/* Public, unauthenticated routes. A user who cannot sign in must be able to reach
                these - putting them behind PrivateRoute would make a forgotten password
                unrecoverable. */}
            <Route path="/forgot-password" element={<ForgotPassword />} />
            <Route path="/reset-password" element={<ResetPassword />} />
            <Route path="/verify-email" element={<VerifyEmail />} />
            <Route element={<PrivateRoute />}>
              {/* The root. Without an explicit route it fell through to `path="*"` and rendered the
                  404 page — which offered a "Go to dashboard" button, so the page looked like a
                  broken redirect rather than a missing route.

                  Placed INSIDE `PrivateRoute` on purpose: an unauthenticated visitor to `/` is sent
                  to sign in, and an authenticated one to the dashboard. That is the behaviour people
                  expect from a root URL, and it reuses the existing guard rather than duplicating
                  the auth check. */}
              <Route path="/" element={<Navigate to="/dashboard" replace />} />
              <Route path="/onboarding" element={<Onboarding />} />
              <Route path="/dashboard" element={<Dashboard />} />
              <Route path="/funds/:schemeCode" element={<FundDetail />} />
              <Route path="/amc/:amcId" element={<Amc />} />
              <Route path="/recommendations" element={<Recommendations />} />
              <Route path="/recommendations/:sessionId" element={<Recommendations />} />
              <Route path="/screener" element={<Screener />} />
              <Route path="/compare" element={<CompareFunds />} />
              <Route path="/goal-planner" element={<GoalPlanner />} />
              <Route path="/goals" element={<Goals />} />
              <Route path="/profile" element={<Profile />} />
              <Route path="/sip-tools" element={<SIPTools />} />
              {/* UX-039: `/portfolio/holdings` was a redirect-only route with live links to it, so
                  "My actual holdings" arrived at the default tab via a redirect hop. The route is
                  gone and the links point at `/portfolio` directly. */}
              <Route path="/portfolio" element={<Portfolio />} />
              <Route path="/portfolio/xray" element={<PortfolioXray />} />
              <Route path="/portfolio/history" element={<PortfolioHistory />} />
              <Route path="/watchlist" element={<WatchlistAlerts />} />
              <Route path="/system-health" element={<SystemHealth />} />
              <Route path="/ensemble-model" element={<EnsembleModel />} />
              <Route path="/model-health" element={<ModelHealth />} />
              <Route path="/backtest" element={<Backtest />} />
              <Route path="/methodology" element={<Methodology />} />
            </Route>
            <Route path="*" element={<NotFound />} />
          </Routes>
        </Suspense>
        </RouteBoundary>
      </AuthProvider>
    </BrowserRouter>
  )
}
