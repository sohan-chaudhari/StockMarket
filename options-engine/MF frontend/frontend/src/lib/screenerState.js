/**
 * Screener work state — filters, search and sort — persisted with a TTL.
 *
 * The problem
 * -----------
 * Setting up a screen is real work: pick a category, a cap band, a risk band, type a search, sort
 * by Sharpe. Then you click into a fund to read about it, come back — and **it is all gone**. So the
 * user rebuilds the same screen, repeatedly, for no reason. That is redundant work the application
 * is imposing on them.
 *
 * What is persisted, and what is deliberately not
 * -----------------------------------------------
 * Two different kinds of state, and they deserve different lifetimes:
 *
 *   **Preferences** — visible columns, page size, one-per-fund. These are a *setting*: the user
 *   chose them, they are still the right choice tomorrow, and they live in `screenerPrefs.js`
 *   without a TTL.
 *
 *   **Work state** — filters, search, sort. This is a *task in progress*. It is meaningful now and
 *   meaningless later, which is exactly what a TTL expresses.
 *
 * Mixing them would be the mistake: expiring someone's column layout after half an hour would be
 * infuriating, and keeping their filter for a category they were curious about last Tuesday would
 * be confusing.
 *
 * Why a TTL at all
 * ----------------
 * Without one, the screen a user set up for a specific question — "large cap, high alpha, sorted by
 * Sharpe" — is still applied a week later, and the page looks broken or empty because the filter no
 * longer matches what they expect. **A stale filter is worse than no filter**, because it fails
 * silently: the user sees a plausible-looking short list and does not know why it is short.
 *
 * 30 minutes is chosen against how the data actually changes: the screener universe is rebuilt
 * nightly, so within a working session the underlying data is stable and the filter is genuinely
 * resumable. Past that, the user has almost certainly moved on to a different question.
 */

export const SCREENER_STATE_KEY = 'leveraged.screener_state'

/** How long a filter/search survives. See the note above on why it is 30 minutes. */
export const SCREENER_STATE_TTL_MS = 30 * 60 * 1000

/** Only these fields are persisted. A whitelist, so a new piece of transient UI state cannot leak
 *  into storage just by being added to the component. */
const PERSISTED_FIELDS = ['filters', 'searchInput', 'filterQuery', 'sortKey', 'sortDir', 'page']

function storage() {
  try {
    if (typeof window !== 'undefined' && window.localStorage) return window.localStorage
  } catch {
    /* sandboxed/private contexts can throw */
  }
  return null
}

/**
 * The saved work state, or `null` if there is none or it has expired.
 *
 * **An expired entry is deleted on read**, not merely ignored. Otherwise it sits in storage
 * forever and the next load has to re-check a timestamp for a state nobody will ever use.
 */
export function loadScreenerState(now = Date.now()) {
  try {
    const store = storage()
    if (!store) return null
    const raw = store.getItem(SCREENER_STATE_KEY)
    if (!raw) return null

    const parsed = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object') return null

    const at = Number(parsed.at) || 0
    if (!at || now - at > SCREENER_STATE_TTL_MS) {
      store.removeItem(SCREENER_STATE_KEY)
      return null
    }

    // Return only the whitelisted fields, and only those actually present.
    const out = {}
    for (const key of PERSISTED_FIELDS) {
      if (parsed[key] !== undefined) out[key] = parsed[key]
    }
    return Object.keys(out).length ? out : null
  } catch {
    return null
  }
}

/** Persist the work state, stamped with the time it was saved. Never throws. */
export function saveScreenerState(state, now = Date.now()) {
  try {
    const store = storage()
    if (!store) return false
    const payload = { at: now }
    for (const key of PERSISTED_FIELDS) {
      if (state?.[key] !== undefined) payload[key] = state[key]
    }
    store.setItem(SCREENER_STATE_KEY, JSON.stringify(payload))
    return true
  } catch {
    return false
  }
}

/** Forget the work state. Used when the user explicitly resets the screen. */
export function clearScreenerState() {
  try {
    const store = storage()
    if (store) store.removeItem(SCREENER_STATE_KEY)
  } catch {
    /* ignore */
  }
}

/** True when a saved state exists and is still fresh — useful for showing "restored" affordance. */
export function hasFreshScreenerState(now = Date.now()) {
  return loadScreenerState(now) !== null
}
