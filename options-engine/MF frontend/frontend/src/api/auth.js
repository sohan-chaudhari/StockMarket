import axios from 'axios'
import client from './client'

const BASE_URL = import.meta.env.VITE_API_URL || 'http://localhost:5000/api/v1'
export const register = (email, password) =>
  client.post('/auth/register', { email, password })

export const login = (email, password) =>
  client.post('/auth/login', { email, password })

export const getMe = () => client.get('/auth/me')

/**
 * Rotate the session using the `httpOnly` refresh cookie (ADR-066).
 *
 * **Removed as a standalone path.** It used to be a bare `axios.post` here *and* another inline in the
 * `client` response interceptor. Two concurrent refreshes against a single-use rotating token are
 * treated as a **replay** and revoke every token for the user, so a page load could sign the user out.
 * Both callers now share one single-flight request in `lib/session.js`.
 */

/**
 * End the session on the server (ADR-065).
 *
 * Uses a BARE axios call rather than `client`, deliberately:
 *  - the `client` response interceptor would treat a 401 here as an expired session and try to
 *    refresh it — pointless while logging out, and it would rotate a token we are discarding,
 *  - and `withCredentials` is REQUIRED so the browser accepts the server's `Set-Cookie` that
 *    clears the refresh cookie. Without it the browser keeps a credential the server has just
 *    invalidated, and the next refresh fails in a way that looks like a bug rather than a logout.
 *
 * `everywhere: true` ends every session on every device, backed by the database.
 */
export const logout = (token, everywhere = false) =>
  axios.post(`${BASE_URL}/auth/logout`, { everywhere }, {
    headers: token ? { Authorization: `Bearer ${token}` } : {},
    withCredentials: true,
  })

// ── Auth lifecycle (Phase 5) ──────────────────────────────────────────────────
//
// These use a BARE axios instance, not `client`, for the same reason `logout` does: none of them
// is authenticated, and routing them through `client` would make the response interceptor treat a
// 401 as an expired session and try to refresh a token the user does not have.

/** The password policy, from the server, so the UI checklist cannot drift from what is enforced. */
export const getPasswordRules = () => axios.get(`${BASE_URL}/auth/password-rules`)

/** Consume a verification token or the 6-digit OTP from the email. */
export const verifyEmail = (userId, token) =>
  axios.post(`${BASE_URL}/auth/verify-email`, { user_id: userId, token })

/** Request another verification email. Always returns 200 - it never reveals whether an account exists. */
export const resendVerification = (email) =>
  axios.post(`${BASE_URL}/auth/resend-verification`, { email })

/** Request a reset. Always returns 200, whether or not the address belongs to an account. */
export const forgotPassword = (email) =>
  axios.post(`${BASE_URL}/auth/forgot-password`, { email })

/** Set a new password. The token is single-use and ends every existing session. */
export const resetPassword = (userId, token, password) =>
  axios.post(`${BASE_URL}/auth/reset-password`, { user_id: userId, password, token })

/**
 * Delete the account.
 *
 * Requires the current password - a session token alone must not be able to destroy an account.
 * Uses `client` (authenticated) rather than bare axios: this one DOES need the access token.
 */
export const deleteAccount = (password) =>
  client.delete('/auth/account', { data: { password } })
