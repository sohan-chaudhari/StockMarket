/**
 * returnTo — safe "come back to where you were" handling (UX-005).
 *
 * A session that expires mid-task used to drop the user on `/dashboard` after re-authentication,
 * losing the page they were reading. Now the origin is carried as a `?next=` parameter, and this
 * module normalises it so it can only ever be a relative in-app path — a raw `next` from the URL
 * would otherwise be an open-redirect.
 */

/** Normalise a candidate return path, or null when it is unsafe/absent. */
export function safeReturnPath(raw) {
  if (typeof raw !== 'string') return null
  const value = raw.trim()
  if (!value) return null
  // Must be an absolute in-app path: a single leading slash, not a protocol-relative `//host`.
  if (!value.startsWith('/') || value.startsWith('//')) return null
  // Never bounce back into the auth screens (that is the loop we are removing).
  if (value.startsWith('/login') || value.startsWith('/register')) return null
  return value
}

/** The current in-app path + query, for building a `?next=` link. */
export function currentPath() {
  try {
    if (typeof window === 'undefined' || !window.location) return '/'
    return `${window.location.pathname}${window.location.search || ''}`
  } catch {
    return '/'
  }
}

/** Build a `/login?next=…` URL for the current location (or a given path). */
export function loginUrlWithNext(path) {
  const target = safeReturnPath(path) || currentPath()
  return `/login?next=${encodeURIComponent(target)}`
}
