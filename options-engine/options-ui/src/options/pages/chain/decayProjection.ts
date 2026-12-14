/**
 * Time-decay ranking for the chain's decay list. Mirrors the production projector
 * (src/core/tuesday_decay_projector.py and frontend decaySelection.js): same score
 * components, same rating tiers, same filters and the same sticky top-N selection.
 * Index held still; premiums come from Black-Scholes via ./data.
 */
import { ncdf, type ChainRow, type Expiry, type OptType, type Underlying } from "@/data/mock"
import { atmOf, decayedPremium, legOf } from "./data"

const RISK_FREE = 0.065
export const TOP_N = 5
/** A challenger must beat the weakest kept row by this many points to displace it (production margin). */
export const SELECTION_MARGIN = 6

export type Recommendation = "EXCELLENT_SELL" | "GOOD_SELL" | "MODERATE_SELL" | "RISKY" | "AVOID"

/** Compression-profile words, as production labels them ("Better" is its top tier). */
export const PROFILE_TEXT: Record<Recommendation, string> = {
  EXCELLENT_SELL: "Better",
  GOOD_SELL: "Elevated",
  MODERATE_SELL: "Moderate",
  RISKY: "Strong",
  AVOID: "Low",
}

export const PROFILE_TITLE: Record<Recommendation, string> = {
  EXCELLENT_SELL: "Better: fast compression and a low chance of finishing ITM",
  GOOD_SELL: "Elevated compression",
  MODERATE_SELL: "Moderate compression",
  RISKY: "Strong compression: most premium gone, more ITM risk",
  AVOID: "Low compression: premium barely decays",
}

export interface DecayContract {
  key: string
  strike: number
  type: OptType
  atm: boolean
  /** Premium today, per unit. */
  now: number
  /** Premium at the checkpoint if the index stays where it is. */
  later: number
  /** ₹ per lot the premium changes by the checkpoint (negative = lost, a seller keeps it). */
  perLot: number
  /** % of today's premium lost by the checkpoint (compression). */
  decayPct: number
  /** % of today's premium still held at the checkpoint (retention). */
  retention: number
  /** % chance the contract finishes in the money at expiry (lower = safer to sell). */
  probItm: number
  liquidity: number
  /** 0-100 selling score: decay + low ITM chance + liquidity + premium size. */
  score: number
  recommendation: Recommendation
}

export interface DecayFilter {
  /** Max % chance of finishing ITM; null = any. */
  maxItm: number | null
  /** Min % of premium lost by the checkpoint; null = any. */
  minDecay: number | null
}

export type PresetId = "top5" | "comp60" | "comp80" | "itm50"

export const DECAY_PRESETS: Record<PresetId, { label: string; filter: DecayFilter }> = {
  top5: { label: "Top 5", filter: { maxItm: 20, minDecay: null } },
  comp60: { label: "Compression >60%", filter: { maxItm: 20, minDecay: 60 } },
  comp80: { label: "Compression >80%", filter: { maxItm: 20, minDecay: 80 } },
  itm50: { label: "ITM <50%", filter: { maxItm: 50, minDecay: null } },
}

/** Probability (%) that the option finishes in the money at expiry, spot held (production _prob_itm). */
export function probItm(spot: number, strike: number, days: number, ivPct: number, type: OptType): number {
  const T = days / 365
  const sigma = ivPct / 100
  if (T <= 0 || sigma <= 0) return (type === "PE" ? spot < strike : spot > strike) ? 100 : 0
  const d2 = (Math.log(spot / strike) + (RISK_FREE - 0.5 * sigma * sigma) * T) / (sigma * Math.sqrt(T))
  return (type === "PE" ? ncdf(-d2) : ncdf(d2)) * 100
}

/** 0-100 liquidity from open interest and volume (production _liquidity_score). */
export function liquidityScore(oi: number, volume: number): number {
  let score = oi >= 40000 ? 60 : oi >= 25000 ? 45 : oi >= 10000 ? 30 : oi >= 5000 ? 15 : 5
  score += volume >= 15000 ? 40 : volume >= 8000 ? 30 : volume >= 3000 ? 20 : volume >= 1000 ? 10 : 5
  return Math.min(100, score)
}

/** Production _selling_score: decay 0-40, low ITM chance 0-35, liquidity 0-15, premium 0-10. */
export function sellingScore(decayPct: number, probItmPct: number, liq: number, prem: number): number {
  let score = decayPct >= 85 ? 40 : decayPct >= 75 ? 35 : decayPct >= 65 ? 28 : decayPct >= 50 ? 20 : 10
  score += probItmPct <= 10 ? 35 : probItmPct <= 20 ? 28 : probItmPct <= 30 ? 20 : probItmPct <= 40 ? 12 : 5
  score += Math.trunc(liq * 0.15)
  score += prem >= 30 ? 10 : prem >= 15 ? 7 : prem >= 8 ? 4 : 2
  return Math.min(100, score)
}

/** Production _recommendation: tier from the score and the ITM chance. */
export function recommendationOf(score: number, probItmPct: number): Recommendation {
  if (score >= 85 && probItmPct <= 15) return "EXCELLENT_SELL"
  if (score >= 70) return "GOOD_SELL"
  if (score >= 55) return "MODERATE_SELL"
  if (score >= 40) return "RISKY"
  return "AVOID"
}

/** Every call and put in the given rows, projected to the checkpoint `day` (days from today). */
export function projectContracts(u: Underlying, expiry: Expiry, rows: ChainRow[], day: number): DecayContract[] {
  const atm = atmOf(u)
  const out: DecayContract[] = []
  for (const r of rows) {
    for (const type of ["CE", "PE"] as const) {
      const leg = legOf(r, type)
      const now = leg.ltp
      const later = decayedPremium(u, expiry, type, r.strike, leg, day)
      const decayPct = now > 0 ? ((now - later) / now) * 100 : 0
      const itm = probItm(u.spot, r.strike, expiry.days, leg.iv, type)
      const liq = liquidityScore(leg.oi, leg.volume)
      const score = sellingScore(decayPct, itm, liq, now)
      out.push({
        key: `${r.strike}-${type}`,
        strike: r.strike,
        type,
        atm: r.strike === atm,
        now,
        later,
        perLot: (later - now) * u.lotSize,
        decayPct,
        retention: 100 - decayPct,
        probItm: itm,
        liquidity: liq,
        score,
        recommendation: recommendationOf(score, itm),
      })
    }
  }
  return out
}

/** Filter, then rank by selling score (strike ascending on ties). Never ranks by a live value. */
export function rankDecayContracts(all: DecayContract[], f: DecayFilter): DecayContract[] {
  return all
    .filter((c) => (f.maxItm == null || c.probItm <= f.maxItm) && (f.minDecay == null || c.decayPct >= f.minDecay))
    .sort((a, b) => b.score - a.score || a.strike - b.strike || (a.type === b.type ? 0 : a.type === "CE" ? -1 : 1))
}

/**
 * Production decaySelection: keep the previous rows that still qualify, and only let a
 * challenger in when it scores at least `margin` above the weakest kept row. Returns the
 * rows in display order plus their keys for the next call.
 */
export function selectTopContracts(
  all: DecayContract[],
  f: DecayFilter,
  prevKeys: string[],
  limit = TOP_N,
  margin = SELECTION_MARGIN,
): { rows: DecayContract[]; keys: string[] } {
  const ranked = rankDecayContracts(all, f)
  const byKey = new Map(ranked.map((c) => [c.key, c]))
  const kept = prevKeys.filter((k) => byKey.has(k)).map((k) => byKey.get(k)!)
  const floor = kept.length >= limit ? Math.min(...kept.map((c) => c.score)) + margin : -Infinity
  const chosen: DecayContract[] = [...kept]
  for (const c of ranked) {
    if (chosen.length >= limit) break
    if (chosen.some((k) => k.key === c.key)) continue
    if (c.score < floor) continue
    chosen.push(c)
  }
  const rows = rankDecayContracts(chosen.slice(0, limit), { maxItm: null, minDecay: null })
  return { rows, keys: rows.map((c) => c.key) }
}
