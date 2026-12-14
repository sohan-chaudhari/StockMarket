import useAuthStore from '../stores/authStore'
import useMarketStore from '../stores/marketStore'

export async function authFetch(path, options = {}) {
  const { token } = useAuthStore.getState()
  const headers = { ...options.headers }
  if (token) {
    headers['Authorization'] = `Bearer ${token}`
  }
  if (!headers['Content-Type'] && !(options.body instanceof FormData)) {
    headers['Content-Type'] = 'application/json'
  }
  let res = await fetch(path, { ...options, headers })
  if (res.status === 401) {
    try {
      const refreshRes = await fetch('/api/auth/refresh', { method: 'POST' })
      if (refreshRes.ok) {
        const refreshData = await refreshRes.json()
        if (refreshData.access_token) {
          useAuthStore.getState().setAuth(refreshData.access_token, refreshData.user)
          headers['Authorization'] = `Bearer ${refreshData.access_token}`
          res = await fetch(path, { ...options, headers })
          return res.json()
        }
      }
    } catch (_) {}
    useAuthStore.getState().clearAuth()
    window.location.href = '/login'
    throw new Error('Unauthorized')
  }
  if (!res.ok) {
    const body = await res.json().catch(() => ({}))
    throw new Error(body.error || `Request failed: ${res.status}`)
  }
  return res.json()
}

export function getAuthHeaders() {
  const { token } = useAuthStore.getState()
  const { symbol } = useMarketStore.getState()
  const headers = { 'X-Symbol': symbol }
  if (token) headers['Authorization'] = `Bearer ${token}`
  return headers
}

export async function signup(data) {
  return authFetch('/api/auth/signup', { method: 'POST', body: JSON.stringify(data) })
}

export async function login(data) {
  return authFetch('/api/auth/login', { method: 'POST', body: JSON.stringify(data) })
}

export async function logout() {
  return authFetch('/api/auth/logout', { method: 'POST' })
}

export async function me() {
  return authFetch('/api/auth/me')
}

export async function deleteAccount(data) {
  return authFetch('/api/auth/delete-account', { method: 'POST', body: JSON.stringify(data) })
}

export async function verifyEmail(data) {
  return authFetch('/api/auth/verify-email', { method: 'POST', body: JSON.stringify(data) })
}

export async function forgotPassword(data) {
  return authFetch('/api/auth/forgot-password', { method: 'POST', body: JSON.stringify(data) })
}

export async function verifyResetOtp(data) {
  return authFetch('/api/auth/verify-reset-otp', { method: 'POST', body: JSON.stringify(data) })
}

export async function resetPassword(data) {
  return authFetch('/api/auth/reset-password', { method: 'POST', body: JSON.stringify(data) })
}

export async function resendVerification(data) {
  return authFetch('/api/auth/resend-verification', { method: 'POST', body: JSON.stringify(data) })
}

export async function redeemBetaCode(data) {
  return authFetch('/api/auth/redeem-code', { method: 'POST', body: JSON.stringify(data) })
}
