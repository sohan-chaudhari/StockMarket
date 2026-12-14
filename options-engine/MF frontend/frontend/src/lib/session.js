import axios from 'axios'
import { setAccessToken } from './tokenStore'

const BASE_URL = import.meta.env.VITE_API_URL || 'http://localhost:5000/api/v1'

/**
 * The one refresh — **single-flight**.
 *
 * Why this exists
 * ---------------
 * `POST /auth/refresh` **rotates** the refresh token, and the server treats a second use of an
 * already-rotated token as a **replay**: it revokes *every* token for that user. So two refreshes
 * running concurrently against one browser do not merely waste a request — they **destroy the
 * session**. Measured in a browser, against the running app:
 *
 *     request  /api/v1/auth/refresh
 *     response → 200     ← boot refresh succeeded, rotating the token
 *     response → 200
 *     response → 401     ← the rotated token reused → treated as a REPLAY
 *     response → 401        → every token for the user is revoked
 *     landed on /login?next=/compare
 *
 * There were **two** independent, un-deduplicated refresh paths — `AuthContext`'s boot effect and the
 * `client` response interceptor — so this was not a development-only artefact:
 *
 *  · React `StrictMode` double-invokes effects in development, so boot fired two refreshes.
 *  · In production, a single 401 arriving while the boot refresh was in flight fired a third — and any
 *    two concurrent 401s fired one each. A user could be signed out by their own page load.
 *
 * The fix is the standard one: **one in-flight promise, shared by every caller.** Concurrent callers
 * await the same request and receive the same payload; a new request is issued only once the previous
 * one has settled.
 *
 * Deliberately a bare `axios` call rather than the shared `client`: routing this through `client`
 * would make the response interceptor treat a failed refresh as an expired session and try to refresh
 * the refresh — an infinite loop, and one the server rate-limits at 30 per 5 minutes.
 */

let inFlight = null

/**
 * Refresh the session, collapsing concurrent calls into one request.
 *
 * @returns the refresh payload (`{ access_token, user }`). The access token has already been stored;
 *          the caller only needs `user` (or nothing at all).
 */
export function refreshAccessToken() {
  if (inFlight) return inFlight

  inFlight = axios
    .post(`${BASE_URL}/auth/refresh`, {}, { withCredentials: true })
    .then(({ data }) => {
      setAccessToken(data.access_token)
      return data
    })
    .finally(() => {
      // Cleared on BOTH outcomes: a failed refresh must not wedge every later attempt behind a rejected
      // promise, and a successful one must not be replayed from memory once it is stale.
      inFlight = null
    })

  return inFlight
}

/** Test seam: forget any in-flight refresh so suites cannot leak state into one another. */
export function resetRefreshFlight() {
  inFlight = null
}
