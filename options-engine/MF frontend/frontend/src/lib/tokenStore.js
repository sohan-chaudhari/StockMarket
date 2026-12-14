/**
 * The access token — in **memory only** (ADR-066).
 *
 * Why this module exists at all: the token used to live in `localStorage`, which means any script
 * on the page could read it, and any XSS could walk away with a live session. A module-scoped
 * variable cannot be read by injected script the way `localStorage` can be enumerated, is gone on
 * reload, and is never written to disk.
 *
 * What this does NOT claim: an XSS *while the tab is open* can still read this variable. That is
 * unavoidable for any token the browser must attach to requests. The win is that it is short-lived
 * (15 minutes) and that the **long-lived** credential — the refresh token — is an `httpOnly`
 * cookie, which JavaScript cannot read at all.
 *
 * Deliberately not a React context or a hook: `api/client.js` needs the token on every request and
 * is not a component. A plain module is the only thing both can share without a circular import.
 */

let accessToken = null

export function getAccessToken() {
  return accessToken
}

export function setAccessToken(token) {
  // Guard against the string "undefined"/"null", which is what `setItem` used to store when a
  // response field was missing — a real bug this replaces.
  accessToken = token && typeof token === 'string' ? token : null
}

export function clearAccessToken() {
  accessToken = null
}

export function hasAccessToken() {
  return Boolean(accessToken)
}
