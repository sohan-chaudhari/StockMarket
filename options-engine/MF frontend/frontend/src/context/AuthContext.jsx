import { createContext, useContext, useState, useEffect, useCallback } from 'react'
import {
  login as apiLogin, register as apiRegister, getMe, logout as apiLogout,
} from '../api/auth'
import { refreshAccessToken } from '../lib/session'
import { clearAccessToken, getAccessToken, setAccessToken } from '../lib/tokenStore'
import { claimClientState, clearUserState } from '../lib/clientState'
import { broadcastLogout, onLogoutElsewhere } from '../lib/authChannel'

const AuthContext = createContext(null)

export function AuthProvider({ children }) {
  const [user, setUser] = useState(null)
  const [loading, setLoading] = useState(true)

  useEffect(() => {
    // Boot IS a refresh (ADR-066).
    //
    // The access token lives in memory, so a page reload always starts without one — by design,
    // because that is what stops it being readable from disk. The `httpOnly` refresh cookie is
    // what survives, and this call trades it for a fresh access token.
    //
    // Previously this read `localStorage` and skipped the round trip entirely. That was faster and
    // was also the vulnerability: the token was sitting in a place any script could read.
    //
    // **One round trip, not two (PERF-09).** The refresh response now carries the user, so the
    // shell is no longer gated on a second `GET /auth/me` call. `getMe` is kept only as a fallback
    // for a server that does not include the user.
    let cancelled = false
    ;(async () => {
      try {
        // Single-flight (lib/session.js). This effect is double-invoked by React `StrictMode` in
        // development, and in production a `client` interceptor refresh can race it. Both now share
        // ONE request: two concurrent refreshes against a single-use rotating token are treated as a
        // replay, which revokes every token for the user — a page load could sign them out.
        const data = await refreshAccessToken()
        if (cancelled) return
        let me = data.user ?? null
        if (!me) {
          const r = await getMe()
          if (cancelled) return
          me = r.data
        }
        if (!cancelled) {
          // UX-002: if a *different* user last used this browser, wipe their watchlist / saved
          // screens / chat before anything renders.
          claimClientState(me?.id)
          setUser(me)
        }
      } catch {
        // No cookie, or an expired one. This is not an error — it is what a signed-out visitor
        // looks like, and it must not be reported as a failure.
        if (!cancelled) {
          clearAccessToken()
          setUser(null)
        }
      } finally {
        if (!cancelled) setLoading(false)
      }
    })()
    return () => { cancelled = true }
  }, [])

  // UX-040: another tab signed out — this tab must not keep believing it is signed in.
  useEffect(() => {
    const unsubscribe = onLogoutElsewhere(() => {
      clearAccessToken()
      clearUserState()
      setUser(null)
    })
    return unsubscribe
  }, [])

  const login = useCallback(async (email, password) => {
    const { data } = await apiLogin(email, password)
    // Only the access token comes back in the body; the refresh token was set as an httpOnly
    // cookie by the server and is deliberately not readable here.
    setAccessToken(data.access_token)
    // UX-002: a different account on the same browser must not inherit the previous user's
    // watchlist, saved screens or assistant history.
    claimClientState(data.user?.id)
    setUser(data.user)
    return data
  }, [])

  const register = useCallback(async (email, password) => {
    // Registration deliberately returns NO tokens: the account must be verified by email before it
    // can act (A4), so there is no session to start yet.
    //
    // This previously did `setAccessToken(data.access_token)` on a response that has no such field,
    // which wrote the literal string "undefined" into storage — a token-shaped value that fails
    // every request it is attached to, and looks like a server bug from the outside.
    const { data } = await apiRegister(email, password)
    return data
  }, [])

  const logout = useCallback(async () => {
    // Capture the token BEFORE clearing, because the server call needs it, and clear immediately:
    // the user asked to leave, so the UI must reflect that without waiting for a round trip.
    const token = getAccessToken()
    clearAccessToken()
    setUser(null)
    // UX-002: this browser's per-user client state leaves with the user.
    clearUserState()
    // UX-040: every other open tab drops its session now, rather than at its next 401.
    broadcastLogout()
    try {
      // The server clears the httpOnly refresh cookie on this response, which is why the request
      // must be made with credentials even though the cookie is not something we can read.
      if (token) await apiLogout(token)
    } catch {
      // Best-effort. A network failure must never trap the user in a session they asked to leave,
      // and the local session is already gone. The server-side denylist entry is the only thing
      // lost, and it is bounded to the 15-minute access-token lifetime anyway.
    }
  }, [])

  return (
    <AuthContext.Provider value={{ user, loading, login, register, logout }}>
      {children}
    </AuthContext.Provider>
  )
}

export const useAuth = () => useContext(AuthContext)
