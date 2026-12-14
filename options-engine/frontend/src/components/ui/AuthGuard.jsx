import { useEffect } from 'react'
import { useNavigate, useLocation } from 'react-router-dom'
import useAuthStore from '../../stores/authStore'

export default function AuthGuard({ children }) {
  const token = useAuthStore((s) => s.token)
  const authLoading = useAuthStore((s) => s.authLoading)
  const navigate = useNavigate()
  const location = useLocation()

  useEffect(() => {
    if (!authLoading && !token) {
      navigate('/login', { state: { from: location }, replace: true })
    }
  }, [authLoading, token, navigate, location])

  if (authLoading) {
    return null
  }

  return children
}
