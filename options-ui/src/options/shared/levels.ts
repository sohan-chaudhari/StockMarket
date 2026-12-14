/** Index levels, computed once so that "floor", "ceiling" and "gamma flip" mean one number on every page. */
import { blackScholes, type ChainRow, type Expiry, type MarketRead, type Underlying } from "@/data/mock"

export interface Levels {
  /** Strike with the most put open interest. */
  floor: number
  /** Strike with the most call open interest. */
  ceiling: number
  /** Null when net dealer gamma does not change sign near the index. */
  flip: number | null
  maxPain: number
}

/** The level near spot where net dealer gamma changes sign. */
export function gammaFlip(u: Underlying, exp: Expiry, chain: ChainRow[]) {
  const T = exp.days / 365
  const at = (S: number) => chain.reduce((s, r) => s + blackScholes("CE", S, r.strike, T, r.ce.iv / 100).gamma * (r.ce.oi - r.pe.oi), 0)
  const flips: number[] = []
  const step = u.step / 4
  let prevS = u.spot * 0.96
  let prev = at(prevS)
  for (let S = prevS + step; S <= u.spot * 1.04; S += step) {
    const v = at(S)
    if (prev * v < 0) flips.push(prevS + (step * Math.abs(prev)) / (Math.abs(prev) + Math.abs(v)))
    prevS = S
    prev = v
  }
  return flips.length ? flips.reduce((a, b) => (Math.abs(b - u.spot) < Math.abs(a - u.spot) ? b : a)) : null
}

export function keyLevels(u: Underlying, exp: Expiry, chain: ChainRow[], read: MarketRead): Levels {
  return { floor: read.support, ceiling: read.resistance, flip: gammaFlip(u, exp, chain), maxPain: read.maxPain }
}
