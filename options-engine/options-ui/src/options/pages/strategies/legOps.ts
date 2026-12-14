/** The leg controls: shift, widen / narrow, add hedge, multiply. All pure. */
import type { Expiry, OptType, Underlying } from "@/data/mock"
import { STRIKE_RANGE, atmOf, expiryOf, newLegId, quote, type BuilderLeg } from "./math"

type Result = { legs: BuilderLeg[] } | { error: string }

const inRange = (u: Underlying, strike: number) => Math.abs(strike - atmOf(u)) <= STRIKE_RANGE * u.step

export function reprice(leg: BuilderLeg, u: Underlying, exp: Expiry): BuilderLeg {
  return { ...leg, price: quote(u, expiryOf(leg, exp), leg.strike, leg.type) }
}

function moveStrikes(legs: BuilderLeg[], u: Underlying, exp: Expiry, move: (l: BuilderLeg) => number): Result {
  const next = legs.map((l) => {
    const delta = move(l)
    return delta ? reprice({ ...l, strike: l.strike + delta }, u, exp) : l
  })
  if (next.some((l) => !inRange(u, l.strike))) return { error: "That would move a leg outside the listed strikes." }
  return { legs: next }
}

export const shiftLegs = (legs: BuilderLeg[], dir: 1 | -1, u: Underlying, exp: Expiry) => moveStrikes(legs, u, exp, () => dir * u.step)

export function widenLegs(legs: BuilderLeg[], dir: 1 | -1, u: Underlying, exp: Expiry): Result {
  const avg = legs.reduce((s, l) => s + l.strike, 0) / legs.length
  const res = moveStrikes(legs, u, exp, (l) => {
    const gap = l.strike - avg
    // Legs at the centre stay put; narrowing never crosses the centre.
    if (Math.abs(gap) < 1e-6 || (dir < 0 && Math.abs(gap) < u.step)) return 0
    return Math.sign(gap) * dir * u.step
  })
  if ("legs" in res && res.legs.every((l, i) => l === legs[i])) return { error: "The strikes are already as close as they can get." }
  return res
}

const netLots = (legs: BuilderLeg[], type: OptType) => legs.filter((l) => l.type === type).reduce((a, l) => a + (l.side === "BUY" ? l.lots : -l.lots), 0)

/** Buys protection two strikes beyond the side you are net short (calls if neither). */
export function addHedge(legs: BuilderLeg[], u: Underlying, exp: Expiry): Result {
  const calls = netLots(legs, "CE")
  const puts = netLots(legs, "PE")
  const type: OptType = puts < 0 && puts <= calls ? "PE" : "CE"
  const same = legs.filter((l) => l.type === type).map((l) => l.strike)
  const base = same.length ? (type === "CE" ? Math.max(...same) : Math.min(...same)) : atmOf(u)
  const strike = base + (type === "CE" ? 2 : -2) * u.step
  if (!inRange(u, strike)) return { error: "No listed strike further out to hedge with." }
  const lots = Math.max(1, -(type === "CE" ? calls : puts))
  const expiryId = legs[0] ? expiryOf(legs[0], exp).id : exp.id
  return { legs: [...legs, reprice({ id: newLegId(), side: "BUY", type, strike, lots, price: 0, expiryId }, u, exp)] }
}

const gcd = (a: number, b: number): number => (b ? gcd(b, a % b) : a)

/** The common multiple of every leg's lots (1 for a plain 1× strategy). */
export const multiplierOf = (legs: BuilderLeg[]) => legs.reduce((g, l) => gcd(l.lots, g), 0) || 1

export function setMultiplier(legs: BuilderLeg[], m: number) {
  const g = multiplierOf(legs)
  return legs.map((l) => ({ ...l, lots: (l.lots / g) * m }))
}
