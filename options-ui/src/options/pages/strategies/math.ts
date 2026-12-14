/**
 * Strategy maths. Unlike lib/payoff.ts this handles legs on different expiries, switched-off
 * legs, "value on a target date" and an IV what-if.
 */
import { EXPIRIES, blackScholes, ncdf, smileIv, type Expiry, type OptType, type StrategyLeg, type Underlying } from "@/data/mock"
import type { Template } from "./templates"

export interface BuilderLeg extends StrategyLeg {
  /** Defaults to the page's selected expiry. */
  expiryId?: string
  /** Switched off: kept in the table, left out of every number. */
  off?: boolean
}

let seq = 0
export const newLegId = () => `sb-${++seq}`

export const STRIKE_RANGE = 24

export const atmOf = (u: Underlying) => Math.round(u.spot / u.step) * u.step

export const strikeList = (u: Underlying) => Array.from({ length: STRIKE_RANGE * 2 + 1 }, (_, i) => atmOf(u) + (i - STRIKE_RANGE) * u.step)

export const shortExpiry = (e: Expiry) => e.label.split(", ")[1] ?? e.label

export const expiryOf = (leg: BuilderLeg, fallback: Expiry) => EXPIRIES.find((e) => e.id === leg.expiryId) ?? fallback

/** Same rounding as the option chain, so prices match it exactly. */
export function quote(u: Underlying, exp: Expiry, strike: number, type: OptType) {
  const p = blackScholes(type, u.spot, strike, exp.days / 365, smileIv(u, strike)).price
  return Math.max(0.05, Math.round(p * 20) / 20)
}

export function legsFromTemplate(tpl: Template, u: Underlying, exp: Expiry): BuilderLeg[] {
  const idx = EXPIRIES.findIndex((e) => e.id === exp.id)
  const calendar = tpl.legs.some((l) => l.next)
  // A calendar needs a later expiry to buy, so on the last one it steps back by one.
  const near = calendar ? Math.min(idx, EXPIRIES.length - 2) : idx
  return tpl.legs.map((l) => {
    const e = EXPIRIES[l.next ? near + 1 : near]
    const strike = atmOf(u) + l.offset * u.step
    return { id: newLegId(), side: l.side, type: l.type, strike, lots: l.lots, price: quote(u, e, strike, l.type), expiryId: e.id }
  })
}

const sign = (l: BuilderLeg) => (l.side === "BUY" ? 1 : -1)

/** Profit/loss if the index is at `S`, `day` days from today, with IV moved by `ivShift` points. */
export function pnlAt(legs: BuilderLeg[], S: number, day: number, ivShift: number, u: Underlying, exp: Expiry) {
  let total = 0
  for (const l of legs) {
    const left = expiryOf(l, exp).days - day
    const value =
      left <= 0
        ? Math.max(0, l.type === "CE" ? S - l.strike : l.strike - S)
        : blackScholes(l.type, Math.max(S, 1), l.strike, left / 365, Math.max(0.01, smileIv(u, l.strike) + ivShift / 100)).price
    total += sign(l) * (value - l.price) * l.lots * u.lotSize
  }
  return total
}

export interface Analysis {
  /** Days from today to the first expiry among the legs — "at expiry" means this day. */
  horizon: number
  multiExpiry: boolean
  maxProfit: number | null // null = unlimited
  maxLoss: number | null // null = unlimited
  breakevens: number[]
  /** Closing levels that end in profit, as [from, to] (0 and Infinity mean open-ended). */
  zones: [number, number][]
  netPremium: number // + received, − paid
  pop: number // 0..1
  margin: number
  /** More options sold than bought on some side: the loss is uncapped or very large. */
  naked: boolean
  rewardRisk: number | null
}

export function analyze(legs: BuilderLeg[], u: Underlying, exp: Expiry): Analysis {
  const days = legs.map((l) => expiryOf(l, exp).days)
  const horizon = legs.length ? Math.min(...days) : exp.days
  const multiExpiry = new Set(days).size > 1
  const at = (S: number) => pnlAt(legs, S, horizon, 0, u, exp)

  // One expiry: the payoff is straight lines between strikes, so the strikes are enough.
  const xs = multiExpiry
    ? Array.from({ length: 801 }, (_, i) => u.spot * (0.6 + (0.8 * i) / 800))
    : [0, ...[...new Set(legs.map((l) => l.strike))].sort((a, b) => a - b)]
  const ys = xs.map(at)
  // Slope above the highest strike comes from the calls alone.
  const upSlope = legs.reduce((a, l) => a + (l.type === "CE" ? sign(l) * l.lots * u.lotSize : 0), 0)

  const breakevens: number[] = []
  for (let i = 1; i < xs.length; i++) {
    const a = ys[i - 1]
    const b = ys[i]
    if ((a < 0 && b >= 0) || (a >= 0 && b < 0)) breakevens.push(xs[i - 1] + ((xs[i] - xs[i - 1]) * -a) / (b - a))
  }
  const lastX = xs[xs.length - 1]
  const lastY = ys[ys.length - 1]
  if (!multiExpiry && upSlope !== 0 && (lastY >= 0 ? upSlope < 0 : upSlope > 0)) breakevens.push(lastX - lastY / upSlope)

  const maxProfit = upSlope > 0 ? null : Math.max(0, ...ys)
  const maxLoss = upSlope < 0 ? null : Math.min(0, ...ys)

  // Chance of profit: lognormal spread of closing levels at the at-the-money IV.
  const sd = u.atmIv * Math.sqrt(Math.max(horizon, 0.5) / 365)
  const cdf = (S: number) => ncdf(Math.log(S / u.spot) / sd)
  const edges = [0, ...breakevens, Infinity]
  let pop = 0
  const zones: [number, number][] = []
  for (let i = 1; i < edges.length; i++) {
    const lo = edges[i - 1]
    const hi = edges[i]
    const mid = hi === Infinity ? (lo || u.spot) * 1.02 : (lo + hi) / 2
    if (at(mid) <= 0) continue
    pop += (hi === Infinity ? 1 : cdf(hi)) - (lo === 0 ? 0 : cdf(lo))
    const prev = zones[zones.length - 1]
    if (prev && prev[1] === lo) prev[1] = hi
    else zones.push([lo, hi])
  }

  const netPremium = legs.reduce((a, l) => a - sign(l) * l.price * l.lots * u.lotSize, 0)

  // Illustrative margin: naked sells block ~15% of the uncovered notional; protected trades block the worst loss.
  const uncovered = (type: OptType) => Math.max(0, -legs.reduce((s, l) => s + (l.type === type ? sign(l) * l.lots : 0), 0))
  const nakedLots = uncovered("CE") + uncovered("PE")
  const naked = nakedLots > 0 || maxLoss === null
  const margin = naked ? Math.max(1, nakedLots) * u.lotSize * u.spot * 0.15 : Math.max(-(maxLoss ?? 0), -Math.min(netPremium, 0))

  const rewardRisk = maxProfit !== null && maxLoss !== null && maxLoss < 0 && maxProfit > 0 ? maxProfit / -maxLoss : null

  return { horizon, multiExpiry, maxProfit, maxLoss, breakevens, zones, netPremium, pop: Math.min(1, Math.max(0, pop)), margin, naked, rewardRisk }
}

export interface NetGreeks {
  delta: number
  gamma: number
  theta: number // ₹ per day
  vega: number // ₹ per 1 point of IV
}

export function netGreeks(legs: BuilderLeg[], u: Underlying, exp: Expiry): NetGreeks {
  const out = { delta: 0, gamma: 0, theta: 0, vega: 0 }
  for (const l of legs) {
    const g = blackScholes(l.type, u.spot, l.strike, expiryOf(l, exp).days / 365, smileIv(u, l.strike))
    const q = sign(l) * l.lots * u.lotSize
    out.delta += g.delta * q
    out.gamma += g.gamma * q
    out.theta += g.theta * q
    out.vega += g.vega * q
  }
  return out
}

/** "Today" in the sample data. */
const TODAY = Date.UTC(2026, 11, 10)

export const dayLabel = (day: number) =>
  new Date(TODAY + day * 86_400_000).toLocaleDateString("en-IN", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" })

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"]

/** Reads a paper position's name, e.g. "NIFTY 15 Dec 24700 CE". */
export function parseContract(contract: string) {
  const [symbol, d, mon, strike, type] = contract.split(" ")
  const month = MONTHS.indexOf(mon)
  if (month < 0 || !Number(strike) || (type !== "CE" && type !== "PE")) return null
  const days = Math.max(0, (Date.UTC(month === 11 ? 2026 : 2027, month, Number(d)) - TODAY) / 86_400_000)
  return { symbol, strike: Number(strike), type: type as OptType, days }
}
