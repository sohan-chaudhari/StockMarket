/**
 * screenerPrefs — localStorage-backed UI preferences for the Screener page
 * (visible columns, page size, variant-collapse toggle). Null-safe and
 * never-throw: a missing/corrupt localStorage degrades to defaults.
 */

export const SCREENER_PREFS_KEY = 'leveraged.screener_prefs'

function storage() {
  try {
    if (typeof window !== 'undefined' && window.localStorage) return window.localStorage
  } catch {
    /* sandboxed/private contexts can throw */
  }
  return null
}

export function loadPrefs() {
  try {
    const store = storage()
    if (!store) return null
    const raw = store.getItem(SCREENER_PREFS_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw)
    return parsed && typeof parsed === 'object' ? parsed : null
  } catch {
    return null
  }
}

export function savePrefs(prefs) {
  try {
    const store = storage()
    if (!store) return false
    store.setItem(SCREENER_PREFS_KEY, JSON.stringify(prefs))
    return true
  } catch {
    return false
  }
}
