import { Navigate, Outlet, useLocation } from 'react-router-dom'
import { useAuth } from '../context/AuthContext'
import PageLoader from './ui/PageLoader'
import { loginUrlWithNext } from '../lib/returnTo'

export default function PrivateRoute() {
  const { user, loading } = useAuth()
  const location = useLocation()
  if (loading) return <PageLoader label="Loading…" />
  // UX-005: send the visitor to sign in, but remember where they were headed.
  if (!user) return <Navigate to={loginUrlWithNext(location.pathname + location.search)} replace />
  return <Outlet />
}
