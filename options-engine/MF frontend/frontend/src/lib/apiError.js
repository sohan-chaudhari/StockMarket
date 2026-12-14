/**
 * apiError — turn any thrown request error into copy a person can act on (UX-017).
 *
 * The audit found raw server strings reaching users in ~20 places, including axios's own
 * `"Request failed with status code 500"` (Goals/Profile showed exactly that). A user-facing message
 * must say **what** happened and **what to do**, never a status code or a snake_case token.
 *
 * Anything that still looks like developer output is replaced with a plain-language message for the
 * status class. A message the server deliberately wrote for a human ("That code is invalid or has
 * expired.") is passed through unchanged.
 */

const GENERIC = 'Something went wrong. Please try again.'

/** Heuristics for "this string was written for a log, not a person". */
function looksTechnical(message) {
  if (!message) return true
  const m = String(message).trim()
  if (!m) return true
  if (/^request failed with status code \d+$/i.test(m)) return true
  if (/^[A-Z][A-Z0-9_]{3,}$/.test(m)) return true          // SCREAMING_SNAKE_CODE
  if (/^[a-z]+(_[a-z0-9]+){2,}$/.test(m)) return true      // snake_case_identifier
  if (/traceback|stack trace|at \w+\.\w+\(|relation "|psycopg|sqlalchemy/i.test(m)) return true
  if (/^(error|exception|internal server error)$/i.test(m)) return true
  return false
}

/** A user-facing message for an error from the API client. Never throws. */
export function userMessage(err, fallback = GENERIC) {
  if (!err) return fallback
  const resp = err.response
  if (!resp) {
    const code = err.code || ''
    if (code === 'ERR_NETWORK' || /network error/i.test(err.message || '')) {
      return 'Could not reach the server. Check your connection and try again.'
    }
    if (code === 'ECONNABORTED' || /timeout/i.test(err.message || '')) {
      return 'The request took too long. Please try again.'
    }
    return fallback
  }

  const data = resp.data
  const serverMsg = typeof data?.error === 'string' ? data.error
    : typeof data?.message === 'string' ? data.message
      : ''
  if (serverMsg && !looksTechnical(serverMsg)) return serverMsg

  const status = resp.status
  if (status === 400) return 'That request was not valid. Please check your input and try again.'
  if (status === 401) return 'Your session has expired. Please sign in again.'
  if (status === 403) return 'You do not have access to that.'
  if (status === 404) return 'We could not find what you asked for.'
  if (status === 409) return 'That conflicts with something that already exists.'
  if (status === 422) return 'Some of the information provided was not valid.'
  if (status === 429) return 'Too many requests. Please wait a moment and try again.'
  if (status === 503) return 'This service is temporarily unavailable. Please try again shortly.'
  if (status >= 500) return 'The server had a problem. Please try again.'
  return fallback
}

export default userMessage
