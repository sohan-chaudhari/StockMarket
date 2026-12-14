/**
 * clientState — per-user browser state isolation (UX-002).
 *
 * The audit found that `saved_screens`, `watchlist`, `screener_state`, `screener_prefs` and the
 * assistant transcript **survived logout and account switching**: a second person signing in on the
 * same browser could see the first person's watchlist, saved screens and AI chat. That is a privacy
 * defect, not a convenience.
 *
 * The fix keeps the convenience for the *same* user (their screens survive a re-login) while
 * guaranteeing that a *different* user never inherits them: the owner's user id is recorded, and the
 * user-scoped keys are cleared the moment a different id takes over — or on logout.
 *
 * Server state is not touched here; every key is client-local.
 */

const OWNER_KEY = 'mfv1:client:owner'

/** Client-local keys that carry per-user data and must never leak between accounts. */
export const USER_SCOPED_KEYS = [
  'leveraged.saved_screens',
  'leveraged.watchlist',
  'leveraged.screener_state',
  'leveraged.screener_prefs',
  'leveraged.assistant_chat',
  'mfv1:auth:pending',
  'mfv1:auth:verified',
]

function store(kind) {
  try {
    if (typeof window === 'undefined') return null
    return kind === 'session' ? window.sessionStorage : window.localStorage
  } catch {
    return null
  }
}

function removeScopedKeys() {
  for (const kind of ['local', 'session']) {
    const s = store(kind)
    if (!s) continue
    for (const key of USER_SCOPED_KEYS) {
      try {
        s.removeItem(key)
      } catch {
        /* quota/private mode — best effort */
      }
    }
  }
}

/** Clear every per-user client key. Called on logout and when a different user signs in. */
export function clearUserState() {
  removeScopedKeys()
  const s = store('local')
  try {
    s?.removeItem(OWNER_KEY)
  } catch {
    /* best effort */
  }
}

/**
 * Record who owns the client state. If a *different* user id owns it, wipe it first.
 * Returns true when state was cleared (a different user took over).
 */
export function claimClientState(userId) {
  if (userId == null || userId === '') return false
  const id = String(userId)
  const s = store('local')
  try {
    const owner = s?.getItem(OWNER_KEY) || null
    if (owner && owner !== id) {
      removeScopedKeys()
      s?.setItem(OWNER_KEY, id)
      return true
    }
    s?.setItem(OWNER_KEY, id)
  } catch {
    /* best effort */
  }
  return false
}
