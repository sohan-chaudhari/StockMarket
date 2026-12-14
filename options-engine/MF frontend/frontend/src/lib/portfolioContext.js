/**
 * portfolioContext — a tiny external store so the Holdings page can publish "what is on
 * screen" to the assistant launcher (which lives in Layout, an ancestor of the page, so
 * React context cannot flow upward).
 *
 * Only a **pointer** is published — the entity type plus suggested questions. Every number
 * the analyst speaks is resolved server-side from the authenticated user's ledger, so the
 * client cannot fabricate a figure (ADR-062).
 */

let current = null
const listeners = new Set()

export function setPortfolioContext(ctx) {
  const next = ctx ? {
    questions: Array.isArray(ctx.questions) ? ctx.questions.slice(0, 4) : [],
  } : null
  const same = JSON.stringify(next) === JSON.stringify(current)
  current = next
  if (!same) listeners.forEach((l) => l())
}

export function clearPortfolioContext() {
  if (current !== null) {
    current = null
    listeners.forEach((l) => l())
  }
}

export function subscribePortfolioContext(listener) {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function getPortfolioContext() {
  return current
}
