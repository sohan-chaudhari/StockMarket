/**
 * compareContext — a tiny external store so the Compare page can publish "what is
 * on screen" to the assistant launcher, which lives in Layout (an ancestor of the
 * page, so React context cannot flow upward).
 *
 * The published object is deliberately small and stable: the compared scheme
 * codes, their names, the as-of date, and suggested questions derived from the
 * loaded payload. The assistant uses it to scope its answers to the comparison.
 */

let current = null
const listeners = new Set()

export function setCompareContext(ctx) {
  current = ctx && ctx.schemeCodes?.length >= 2 ? ctx : null
  listeners.forEach((l) => l())
}

export function clearCompareContext() {
  if (current !== null) {
    current = null
    listeners.forEach((l) => l())
  }
}

export function subscribeCompareContext(listener) {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function getCompareContext() {
  return current
}
