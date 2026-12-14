/**
 * provenanceBus — the last analytics response's provenance, for the shell (IS-04).
 *
 * Wiring an `AsOf` line into twenty section headers by hand would leave the ones
 * nobody remembered without a data age, which is exactly the inconsistency IS-04 exists
 * to remove. Instead the API client reports each response's `provenance` here (one line
 * in `_req`), and the analytics shell renders the age of the most recent response — so
 * *every* view shows when its data is from, with no per-section work and no chance of a
 * new section forgetting.
 *
 * Deliberately a plain subscription bus, not a store: it holds one value, it is written
 * by the data layer and read by one shell component, and it must never re-render a
 * section.
 */

let latest = null
let source = null
const listeners = new Set()

/** Called by the analytics API client for every response that carries provenance. */
export function reportProvenance(url, provenance) {
  if (!provenance || typeof provenance !== 'object') return
  latest = provenance
  source = url
  for (const fn of listeners) {
    try { fn(latest, source) } catch { /* a bad listener must not break a fetch */ }
  }
}

export function getLatest() {
  return { provenance: latest, source }
}

export function subscribeProvenance(fn) {
  listeners.add(fn)
  return () => listeners.delete(fn)
}
