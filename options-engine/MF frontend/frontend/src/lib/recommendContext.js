/**
 * recommendContext — a tiny external store so the Recommendations page can publish
 * "what is on screen" to the assistant launcher, which lives in Layout (an ancestor
 * of the page, so React context cannot flow upward).
 *
 * Only a **pointer** is published (the session id plus the settings that identify
 * the view). The assistant resolves the facts server-side, for the authenticated
 * user — the client never sends the numbers, so it cannot fabricate them.
 */

let current = null
const listeners = new Set()

export function setRecommendContext(ctx) {
  const next = ctx && ctx.sessionId ? {
    sessionId: ctx.sessionId,
    nFunds: ctx.nFunds ?? null,
    strategyIndex: ctx.strategyIndex ?? null,
    questions: Array.isArray(ctx.questions) ? ctx.questions.slice(0, 4) : [],
  } : null
  const same = JSON.stringify(next) === JSON.stringify(current)
  current = next
  if (!same) listeners.forEach((l) => l())
}

export function clearRecommendContext() {
  if (current !== null) {
    current = null
    listeners.forEach((l) => l())
  }
}

export function subscribeRecommendContext(listener) {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function getRecommendContext() {
  return current
}
