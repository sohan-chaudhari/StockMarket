/** Derived synthetic data for the chain views. Everything is computed from `@/data/mock`, so it never changes between loads. */
import { EXPIRIES, blackScholes, buildChain, type ChainRow, type Expiry, type Leg, type MarketRead, type OptType, type Side, type Underlying } from "@/data/mock"
import { int, num } from "@/lib/format"
import { expiryFor, liveChain } from "@/data/live"

const CORE = 12
const WIDE = 30

/**
 * ±30 strikes for one expiry. The inner ±12 rows are the exact rows the rest of the
 * site uses (same OI and volume), the outer rows only extend the table.
 */
export function fullChain(u: Underlying, exp: Expiry): ChainRow[] {
  const live = liveChain(u.symbol, exp.id) // ±30 strikes from the backend
  if (live) return live
  const core = new Map(buildChain(u, exp, CORE).map((r) => [r.strike, r]))
  return buildChain(u, exp, WIDE).map((r) => core.get(r.strike) ?? r)
}

export const atmOf = (u: Underlying) => Math.round(u.spot / u.step) * u.step

/** Rows within ±n strikes of the at-the-money strike. */
export const around = (u: Underlying, rows: ChainRow[], n: number) => rows.filter((r) => Math.abs(r.strike - atmOf(u)) <= n * u.step)

export const coreRows = (u: Underlying, rows: ChainRow[]) => around(u, rows, CORE)

export const expiryById = (id: string) => expiryFor(id)
export const shortDate = (e: Expiry) => e.label.split(", ")[1] ?? e.label
/** Current expiry list as select options (a function: the list is live). */
export const expiryOptions = () => EXPIRIES.map((e) => ({ value: e.id, label: e.label, hint: `${e.days} DTE` }))

export const expectedMove = (u: Underlying, exp: Expiry) => u.spot * u.atmIv * Math.sqrt(exp.days / 365)

export const legOf = (r: ChainRow, type: OptType) => (type === "CE" ? r.ce : r.pe)
export const intrinsic = (type: OptType, spot: number, strike: number) => Math.max(0, type === "CE" ? spot - strike : strike - spot)

export function moneyness(u: Underlying, type: OptType, strike: number): "ITM" | "ATM" | "OTM" {
  if (strike === atmOf(u)) return "ATM"
  return (type === "CE" ? strike < u.spot : strike > u.spot) ? "ITM" : "OTM"
}

/* ---------------- liquidity ---------------- */

export type Liquidity = "good" | "fair" | "wide"
export const spreadPct = (l: Leg) => ((l.ask - l.bid) / Math.max(l.ltp, 0.05)) * 100
export function liquidity(l: Leg): Liquidity {
  const s = spreadPct(l)
  return s <= 0.5 ? "good" : s <= 2 ? "fair" : "wide"
}
export const LIQUIDITY_TEXT: Record<Liquidity, string> = {
  good: "easy to trade (tight bid–ask)",
  fair: "average bid–ask gap",
  wide: "wide bid–ask gap, you may get a poor price",
}
export const LIQUIDITY_BG: Record<Liquidity, string> = { good: "bg-up", fair: "bg-warn", wide: "bg-down" }

/* ---------------- ceiling / floor ---------------- */

export interface Marks {
  /** Strike with the most call OI. */
  ceiling: number
  /** Strike with the most put OI. */
  floor: number
}

export function marksOf(rows: ChainRow[]): Marks {
  return {
    ceiling: rows.reduce((a, r) => (r.ce.oi > a.ce.oi ? r : a)).strike,
    floor: rows.reduce((a, r) => (r.pe.oi > a.pe.oi ? r : a)).strike,
  }
}

/* ---------------- what the price and OI changes mean ---------------- */

export function activity(l: Leg) {
  if (l.oiChg >= 0) return l.chg >= 0 ? "Buyers adding" : "Sellers adding"
  return l.chg >= 0 ? "Sellers closing" : "Buyers exiting"
}

/* ---------------- best strikes ---------------- */

export type Want = "rise" | "fall" | "decay"

export const wantFor = (bias: MarketRead["bias"]): Want => (bias === "Bullish" ? "rise" : bias === "Bearish" ? "fall" : "decay")

export const WANT_TEXT: Record<Want, string> = { rise: "Price rises", fall: "Price falls", decay: "Time decay" }

export interface Pick {
  id: string
  rank: number
  strike: number
  type: OptType
  side: Side
  delta: number
  score: number
  premium: number
  why: string[]
}

const clamp = (n: number) => Math.min(1, Math.max(0, n))

/**
 * Match score 0–100. Buying a move favours a mid delta, tight spread, heavy trading and slow
 * time loss. Selling for time decay favours a low delta, a strike beyond the OI ceiling or floor
 * and fast time loss.
 */
export function rankStrikes(u: Underlying, rows: ChainRow[], want: Want, marks: Marks): Pick[] {
  const types: OptType[] = want === "rise" ? ["CE"] : want === "fall" ? ["PE"] : ["CE", "PE"]
  const maxVol = Math.max(1, ...rows.flatMap((r) => [r.ce.volume, r.pe.volume]))
  const out: Omit<Pick, "rank">[] = []
  for (const r of rows) {
    for (const type of types) {
      const l = legOf(r, type)
      const d = Math.abs(l.delta)
      const otm = type === "CE" ? r.strike > u.spot : r.strike < u.spot
      if (want === "decay" ? !otm || d < 0.05 || d > 0.4 : d < 0.15 || d > 0.75) continue
      const liq = clamp(1 - spreadPct(l) / 2)
      const vol = l.volume / maxVol
      const bleed = Math.abs(l.theta) / Math.max(l.ltp, 0.05)
      const beyondWall = type === "CE" ? r.strike >= marks.ceiling : r.strike <= marks.floor
      const wall = type === "CE" ? marks.ceiling : marks.floor
      let score: number
      const why: string[] = []
      if (want === "decay") {
        const fit = clamp(1 - Math.abs(d - 0.2) / 0.2)
        score = 30 * fit + 25 * (beyondWall ? 1 : 0.3) + 25 * clamp(bleed / 0.2) + 20 * liq
        if (beyondWall) why.push(`At or beyond the ${type === "CE" ? "call ceiling" : "put floor"} of ${int(wall)}`)
        why.push(`Loses about ${num(bleed * 100, 0)}% of its value a day if the index stays still`)
        why.push(`About ${num((1 - d) * 100, 0)}% chance it expires worthless`)
      } else {
        const fit = clamp(1 - Math.abs(d - 0.45) / 0.35)
        const room = type === "CE" ? r.strike < marks.ceiling : r.strike > marks.floor
        score = 35 * fit + 20 * liq + 20 * vol + 15 * clamp(1 - bleed / 0.25) + 10 * (room ? 1 : 0)
        why.push(`Gains about ₹${num(d)} for every point the index ${want === "rise" ? "rises" : "falls"}`)
        if (room) why.push(`Strike is inside the ${type === "CE" ? "call ceiling" : "put floor"} of ${int(wall)}`)
        why.push(`Costs about ${num(bleed * 100, 0)}% a day in time decay`)
      }
      if (liquidity(l) === "good") why.push("Tight bid–ask")
      if (vol > 0.6) why.push("Heavily traded")
      out.push({
        id: `${r.strike}-${type}`,
        strike: r.strike,
        type,
        side: want === "decay" ? "SELL" : "BUY",
        delta: l.delta,
        score: Math.round(score),
        premium: l.ltp,
        why,
      })
    }
  }
  return out.sort((a, b) => b.score - a.score || a.strike - b.strike).map((p, i) => ({ ...p, rank: i + 1 }))
}

/* ---------------- time decay ---------------- */

/** Premium after `elapsed` days if the index stays exactly where it is. */
export function decayedPremium(u: Underlying, exp: Expiry, type: OptType, strike: number, l: Leg, elapsed: number) {
  const left = exp.days - elapsed
  if (left <= 0) return intrinsic(type, u.spot, strike)
  if (elapsed <= 0) return l.ltp
  return blackScholes(type, u.spot, strike, left / 365, l.iv / 100).price
}
