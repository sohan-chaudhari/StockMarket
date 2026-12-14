/**
 * Cross-tab auth signalling and wizard-state persistence.
 *
 * Two problems this solves, both reported from real use:
 *
 * 1. **The wizard lost its place.** Switching tabs (or a mobile browser discarding a background
 *    tab's memory) unmounted the signup wizard and dropped the verification step entirely - the
 *    user came back to the sign-in page with a pending, unverified account and no way to finish.
 *    The step and the pending account are now persisted, so a remount resumes exactly where it was.
 *
 * 2. **Tabs did not know about each other.** Verifying through the emailed link in a NEW tab left
 *    the ORIGINAL tab sitting on the code screen forever, because nothing told it the account was
 *    already verified. Verification now broadcasts, and every other open tab redirects.
 *
 * `localStorage` + the `storage` event is used rather than `BroadcastChannel`: the `storage` event
 * is supported everywhere, and it fires in every tab EXCEPT the one that wrote it - which is exactly
 * the semantics wanted, since the writing tab navigates itself.
 */

const VERIFIED_KEY = 'mfv1:auth:verified'
const PENDING_KEY = 'mfv1:auth:pending'

// ── 1. Pending signup, so a remount resumes ───────────────────────────────────

/** Remember an in-flight signup so switching tabs (or a reload) does not lose it.
 *
 * Only `email` and `userId` are persisted, and anything else is DROPPED rather than stored. The
 * caller must not be able to leak a password into sessionStorage by passing one - a whitelist is
 * the only version of this that cannot go wrong.
 */
export function savePendingSignup(payload) {
  try {
    const safe = { email: payload?.email, userId: payload?.userId, at: Date.now() }
    sessionStorage.setItem(PENDING_KEY, JSON.stringify(safe))
  } catch { /* private mode - the wizard still works, it just will not survive a remount */ }
}

/** The in-flight signup, or null. Expires after 24h so a stale one cannot hijack a later visit. */
export function loadPendingSignup() {
  try {
    const raw = sessionStorage.getItem(PENDING_KEY)
    if (!raw) return null
    const data = JSON.parse(raw)
    if (!data?.email || Date.now() - (data.at || 0) > 24 * 60 * 60 * 1000) {
      clearPendingSignup()
      return null
    }
    return data
  } catch {
    return null
  }
}

export function clearPendingSignup() {
  try { sessionStorage.removeItem(PENDING_KEY) } catch { /* ignore */ }
}

// ── 2. Verification broadcast, so other tabs react ────────────────────────────

/**
 * Announce that an account has been verified.
 *
 * Written to `localStorage` purely to trigger the `storage` event in OTHER tabs. The value carries
 * the user id so a tab can decide whether the event concerns it.
 */
export function broadcastVerified(userId) {
  try {
    localStorage.setItem(VERIFIED_KEY, JSON.stringify({ userId: String(userId), at: Date.now() }))
  } catch { /* ignore */ }
}

/**
 * Run `onVerified(userId)` when another tab verifies an account.
 *
 * Returns an unsubscribe function. The listener is deliberately kept out of React so it can be
 * registered once and cannot miss an event between renders.
 */
export function onVerifiedElsewhere(onVerified) {
  const handler = (e) => {
    if (e.key !== VERIFIED_KEY || !e.newValue) return
    try {
      const data = JSON.parse(e.newValue)
      onVerified(data?.userId)
    } catch { /* ignore malformed */ }
  }
  window.addEventListener('storage', handler)
  return () => window.removeEventListener('storage', handler)
}

// ── 3. Logout broadcast (UX-040) ──────────────────────────────────────────────
//
// Access tokens live in memory per tab, so a logout in one tab used to leave every other tab
// believing it was signed in until its own next 401 — an unlocked session on a shared machine for
// up to the access-token lifetime. Logging out now tells the other tabs to drop their session
// immediately.

const LOGOUT_KEY = 'mfv1:auth:logout'

/** Announce that the session has ended, so other tabs sign out at once. */
export function broadcastLogout() {
  try {
    localStorage.setItem(LOGOUT_KEY, JSON.stringify({ at: Date.now() }))
  } catch { /* ignore */ }
}

/**
 * Run `onLogout()` when another tab signs out. Returns an unsubscribe function.
 * The value is not trusted for anything except "a logout happened".
 */
export function onLogoutElsewhere(onLogout) {
  const handler = (e) => {
    if (e.key !== LOGOUT_KEY || !e.newValue) return
    try {
      onLogout()
    } catch { /* ignore */ }
  }
  window.addEventListener('storage', handler)
  return () => window.removeEventListener('storage', handler)
}
