import axios from 'axios'
import { clearAccessToken, getAccessToken } from '../lib/tokenStore'
import { refreshAccessToken } from '../lib/session'
import { loginUrlWithNext } from '../lib/returnTo'

const BASE_URL = import.meta.env.VITE_API_URL || 'http://localhost:5000/api/v1'

/**
 * `withCredentials` is required for the browser to send and store the `httpOnly` refresh cookie
 * (ADR-066). Without it the cookie is neither attached on refresh nor saved from the login
 * response, and every session silently ends 15 minutes after login.
 */
const client = axios.create({ baseURL: BASE_URL, withCredentials: true })

client.interceptors.request.use((config) => {
  const token = getAccessToken()
  if (token) config.headers.Authorization = `Bearer ${token}`
  return config
})

client.interceptors.response.use(
  (res) => res,
  async (err) => {
    const original = err.config
    const url = original?.url || ''

    // Never try to refresh a refresh (or any other auth call). Recursing here is the classic
    // infinite loop: a rejected refresh returns 401, which triggers another refresh, and the
    // endpoint is rate-limited server-side at 30 per 5 minutes.
    const isAuthCall = url.includes('/auth/refresh') || url.includes('/auth/login')

    // One refresh attempt, then out.
    if (err.response?.status === 401 && !original._retry && !isAuthCall) {
      original._retry = true
      try {
        // Single-flight (see `lib/session.js`): the boot effect and this interceptor used to issue
        // separate refreshes, and two concurrent refreshes against a single-use rotating token are
        // treated as a REPLAY — which revokes every token for the user. One in-flight promise now
        // serves both, so a 401 during boot can no longer kill the session it was trying to save.
        const data = await refreshAccessToken()
        original.headers.Authorization = `Bearer ${data.access_token}`
        return client(original)
      } catch {
        clearAccessToken()
        // `replace` rather than `href` so the dead page is not left in history. UX-005: carry the
        // destination, so re-authenticating returns the user to the task they were in.
        window.location.replace(loginUrlWithNext())
      }
    }
    return Promise.reject(err)
  }
)

export default client
