/**
 * Static, synthetic market data for the Options UI preview.
 * No backend, no network: everything is generated deterministically so the
 * page looks the same on every load. Option prices and Greeks come from
 * Black-Scholes, so LTP, delta, payoff and probability all agree.
 */

export type OptType = "CE" | "PE"
export type Side = "BUY" | "SELL"

export interface Underlying {
  symbol: string
  name: string
  spot: number
  prevClose: number
  step: number
  lotSize: number
  atmIv: number // decimal, e.g. 0.128
}

export const UNDERLYINGS: Underlying[] = [
  { symbol: "NIFTY", name: "NIFTY 50", spot: 24736.32, prevClose: 24542.4, step: 50, lotSize: 65, atmIv: 0.128 },
  { symbol: "BANKNIFTY", name: "NIFTY BANK", spot: 52890.15, prevClose: 52512.05, step: 100, lotSize: 30, atmIv: 0.142 },
  { symbol: "FINNIFTY", name: "NIFTY FIN SERVICE", spot: 24312.8, prevClose: 24189.4, step: 50, lotSize: 65, atmIv: 0.135 },
]

export interface Expiry {
  id: string
  label: string // "Tue, 15 Dec"
  days: number // calendar days to expiry
  kind: "Weekly" | "Monthly"
}

export const EXPIRIES: Expiry[] = [
  { id: "2026-12-15", label: "Tue, 15 Dec", days: 5, kind: "Weekly" },
  { id: "2026-12-22", label: "Tue, 22 Dec", days: 12, kind: "Weekly" },
  { id: "2026-12-29", label: "Tue, 29 Dec", days: 19, kind: "Monthly" },
  { id: "2027-01-05", label: "Tue, 5 Jan", days: 26, kind: "Weekly" },
  { id: "2027-01-12", label: "Tue, 12 Jan", days: 33, kind: "Weekly" },
  { id: "2027-01-26", label: "Tue, 26 Jan", days: 47, kind: "Monthly" },
  { id: "2027-02-23", label: "Tue, 23 Feb", days: 75, kind: "Monthly" },
  { id: "2027-03-30", label: "Tue, 30 Mar", days: 110, kind: "Monthly" },
]

/* ---------------- maths ---------------- */

const R = 0.065

function erf(x: number) {
  const s = Math.sign(x)
  const a = Math.abs(x)
  const t = 1 / (1 + 0.3275911 * a)
  const y = 1 - ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-a * a)
  return s * y
}
export const ncdf = (x: number) => 0.5 * (1 + erf(x / Math.SQRT2))
const npdf = (x: number) => Math.exp(-0.5 * x * x) / Math.sqrt(2 * Math.PI)

export interface Greeks {
  price: number
  delta: number
  gamma: number
  theta: number // per day
  vega: number // per 1 vol point
}

export function blackScholes(type: OptType, S: number, K: number, T: number, iv: number): Greeks {
  const t = Math.max(T, 1 / 3650)
  const sq = iv * Math.sqrt(t)
  const d1 = (Math.log(S / K) + (R + 0.5 * iv * iv) * t) / sq
  const d2 = d1 - sq
  const disc = Math.exp(-R * t)
  const gamma = npdf(d1) / (S * sq)
  const vega = (S * npdf(d1) * Math.sqrt(t)) / 100
  if (type === "CE") {
    const price = S * ncdf(d1) - K * disc * ncdf(d2)
    const theta = (-(S * npdf(d1) * iv) / (2 * Math.sqrt(t)) - R * K * disc * ncdf(d2)) / 365
    return { price, delta: ncdf(d1), gamma, theta, vega }
  }
  const price = K * disc * ncdf(-d2) - S * ncdf(-d1)
  const theta = (-(S * npdf(d1) * iv) / (2 * Math.sqrt(t)) + R * K * disc * ncdf(-d2)) / 365
  return { price, delta: ncdf(d1) - 1, gamma, theta, vega }
}

/** Deterministic pseudo-random numbers so the preview never changes between loads. */
function seeded(seed: number) {
  let s = seed >>> 0
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0
    return s / 4294967296
  }
}

/* ---------------- option chain ---------------- */

export interface Leg {
  ltp: number
  chg: number
  chgPct: number
  oi: number // contracts
  oiChg: number // contracts
  iv: number // percent
  delta: number
  theta: number
  gamma: number
  vega: number
  volume: number // contracts traded today
  bid: number
  ask: number
  theo: number // model price at the at-the-money IV
}

export interface ChainRow {
  strike: number
  ce: Leg
  pe: Leg
}

/** IV smile: puts below spot carry more IV (normal index skew). */
export function smileIv(u: Underlying, K: number) {
  const m = ((K - u.spot) / u.spot) * 100
  return Math.max(0.08, u.atmIv - 0.009 * m + 0.0035 * m * m)
}

export function buildChain(u: Underlying, exp: Expiry, width = 12): ChainRow[] {
  const rand = seeded(Math.round(u.spot) + exp.days * 97)
  const T = exp.days / 365
  const atm = Math.round(u.spot / u.step) * u.step
  // Where traders sit: call writers above spot, put writers below.
  const callWall = atm + u.step * 5
  const putWall = atm - u.step * 5
  const rows: ChainRow[] = []
  for (let i = -width; i <= width; i++) {
    const K = atm + i * u.step
    const iv = smileIv(u, K)
    const mk = (type: OptType): Leg => {
      const g = blackScholes(type, u.spot, K, T, iv)
      const gPrev = blackScholes(type, u.prevClose, K, T + 1 / 365, iv)
      const wall = type === "CE" ? callWall : putWall
      const near = Math.exp(-(((K - wall) / (u.step * 3)) ** 2))
      const atmBump = Math.exp(-(((K - atm) / (u.step * 6)) ** 2))
      const sideBias = type === "CE" ? (K >= atm ? 1 : 0.35) : K <= atm ? 1 : 0.35
      const oi = Math.round((18000 + 120000 * near + 60000 * atmBump) * sideBias * (0.85 + rand() * 0.3))
      const oiChg = Math.round(oi * (type === "CE" ? 0.06 : 0.12) * (rand() * 1.6 - 0.4))
      const ltp = Math.max(0.05, Math.round(g.price * 20) / 20)
      const prev = Math.max(0.05, gPrev.price)
      return {
        ltp,
        chg: ltp - prev,
        chgPct: ((ltp - prev) / prev) * 100,
        oi,
        oiChg,
        iv: iv * 100,
        delta: g.delta,
        theta: g.theta,
        gamma: g.gamma,
        vega: g.vega,
        volume: Math.round(oi * (2 + 6 * atmBump) * (0.7 + rand() * 0.6)),
        bid: Math.max(0.05, ltp - 0.05 * (1 + Math.round(rand() * 3 + Math.abs(i) / 3))),
        ask: ltp + 0.05 * (1 + Math.round(rand() * 3 + Math.abs(i) / 3)),
        theo: Math.max(0.05, blackScholes(type, u.spot, K, T, u.atmIv).price),
      }
    }
    rows.push({ strike: K, ce: mk("CE"), pe: mk("PE") })
  }
  return rows
}

/* ---------------- plain-English market read ---------------- */

export interface MarketRead {
  bias: "Bullish" | "Bearish" | "Rangebound"
  tone: "up" | "down" | "watch"
  support: number
  resistance: number
  pcr: number
  expectedMove: number
  rangeLow: number
  rangeHigh: number
  maxPain: number
  ivRank: number
  vix: number
  headline: string
  points: { tone: "up" | "down" | "watch"; title: string; text: string }[]
}

export function readMarket(u: Underlying, exp: Expiry, chain: ChainRow[]): MarketRead {
  if (!chain.length) throw new Error("readMarket: empty option chain")
  const resistance = chain.reduce((a, r) => (r.ce.oi > a.ce.oi ? r : a)).strike
  const support = chain.reduce((a, r) => (r.pe.oi > a.pe.oi ? r : a)).strike
  const callOi = chain.reduce((s, r) => s + r.ce.oi, 0)
  const putOi = chain.reduce((s, r) => s + r.pe.oi, 0)
  const pcr = putOi / callOi
  const expectedMove = u.spot * u.atmIv * Math.sqrt(exp.days / 365)
  // max pain = expiry level where option buyers collectively lose the most
  let maxPain = chain[0].strike
  let best = Infinity
  for (const k of chain) {
    let pay = 0
    for (const r of chain) pay += Math.max(0, k.strike - r.strike) * r.ce.oi + Math.max(0, r.strike - k.strike) * r.pe.oi
    if (pay < best) {
      best = pay
      maxPain = k.strike
    }
  }
  const bias: MarketRead["bias"] = pcr > 1.3 ? "Bullish" : pcr < 0.7 ? "Bearish" : "Rangebound"
  const tone = bias === "Bullish" ? "up" : bias === "Bearish" ? "down" : "watch"
  const f = (n: number) => n.toLocaleString("en-IN", { maximumFractionDigits: 0 })
  return {
    bias,
    tone,
    support,
    resistance,
    pcr,
    expectedMove,
    rangeLow: u.spot - expectedMove,
    rangeHigh: u.spot + expectedMove,
    maxPain,
    ivRank: 32,
    vix: 13.4,
    headline: `Traders expect ${u.symbol} to stay between ${f(support)} and ${f(resistance)} until ${exp.label} expiry.`,
    points: [
      {
        tone: "down",
        title: `Ceiling near ${f(resistance)}`,
        text: `The most call options are open at ${f(resistance)}. Sellers there profit if ${u.symbol} stays below it, so rallies often slow down here.`,
      },
      {
        tone: "up",
        title: `Floor near ${f(support)}`,
        text: `The most put options are open at ${f(support)}. Sellers there defend this level, so dips often find buyers here.`,
      },
      {
        tone: "watch",
        title: `Options are fairly cheap (IV rank ${32}%)`,
        text: `Implied volatility is in the lower third of its 1-year range. Buying options costs less than usual; selling them earns less than usual.`,
      },
      {
        tone: "watch",
        title: `Expected move ±${f(expectedMove)} points`,
        text: `Option prices imply ${u.symbol} will most likely close between ${f(u.spot - expectedMove)} and ${f(u.spot + expectedMove)} on ${exp.label} (about a 68% chance).`,
      },
    ],
  }
}

/* ---------------- intraday price series ---------------- */

export interface Bar {
  time: number // unix seconds
  value: number
}

export function intradaySeries(u: Underlying): Bar[] {
  const rand = seeded(Math.round(u.spot * 7))
  const start = Date.UTC(2026, 11, 10, 3, 45) / 1000 // 09:15 IST
  const n = 75
  const raw: number[] = [0]
  for (let i = 1; i < n; i++) raw.push(raw[i - 1] + (rand() - 0.47) * u.spot * 0.0012)
  // stretch the walk so it opens at prevClose-ish and closes exactly at spot
  const open = u.prevClose * 1.0008
  const end = raw[n - 1]
  return raw.map((r, i) => ({
    time: start + i * 300,
    value: open + r + ((u.spot - open - end) * i) / (n - 1),
  }))
}

/* ---------------- strategies ---------------- */

export interface StrategyLeg {
  id: string
  side: Side
  type: OptType
  strike: number
  lots: number
  price: number
}

export type View = "Bullish" | "Bearish" | "Rangebound" | "Volatile"

export interface Preset {
  id: string
  name: string
  view: View
  summary: string
  risk: "Limited" | "Unlimited"
  build: (atm: number, step: number) => Omit<StrategyLeg, "id" | "price">[]
}

export const PRESETS: Preset[] = [
  { id: "buy-call", name: "Buy Call", view: "Bullish", risk: "Limited", summary: "Profit if the index rises above strike + premium. Loss capped at what you pay.", build: (a) => [{ side: "BUY", type: "CE", strike: a, lots: 1 }] },
  { id: "bull-call", name: "Bull Call Spread", view: "Bullish", risk: "Limited", summary: "Cheaper bullish bet. Profit and loss both capped.", build: (a, s) => [{ side: "BUY", type: "CE", strike: a, lots: 1 }, { side: "SELL", type: "CE", strike: a + 4 * s, lots: 1 }] },
  { id: "bull-put", name: "Bull Put Spread", view: "Bullish", risk: "Limited", summary: "Earn premium if the index stays above the sold put.", build: (a, s) => [{ side: "SELL", type: "PE", strike: a - 2 * s, lots: 1 }, { side: "BUY", type: "PE", strike: a - 6 * s, lots: 1 }] },
  { id: "buy-put", name: "Buy Put", view: "Bearish", risk: "Limited", summary: "Profit if the index falls below strike − premium. Loss capped at what you pay.", build: (a) => [{ side: "BUY", type: "PE", strike: a, lots: 1 }] },
  { id: "bear-put", name: "Bear Put Spread", view: "Bearish", risk: "Limited", summary: "Cheaper bearish bet. Profit and loss both capped.", build: (a, s) => [{ side: "BUY", type: "PE", strike: a, lots: 1 }, { side: "SELL", type: "PE", strike: a - 4 * s, lots: 1 }] },
  { id: "bear-call", name: "Bear Call Spread", view: "Bearish", risk: "Limited", summary: "Earn premium if the index stays below the sold call.", build: (a, s) => [{ side: "SELL", type: "CE", strike: a + 2 * s, lots: 1 }, { side: "BUY", type: "CE", strike: a + 6 * s, lots: 1 }] },
  { id: "iron-condor", name: "Iron Condor", view: "Rangebound", risk: "Limited", summary: "Earn premium if the index stays inside a range. Loss capped by the wings.", build: (a, s) => [{ side: "SELL", type: "PE", strike: a - 5 * s, lots: 1 }, { side: "BUY", type: "PE", strike: a - 9 * s, lots: 1 }, { side: "SELL", type: "CE", strike: a + 5 * s, lots: 1 }, { side: "BUY", type: "CE", strike: a + 9 * s, lots: 1 }] },
  { id: "iron-fly", name: "Iron Butterfly", view: "Rangebound", risk: "Limited", summary: "Bigger premium, narrower range. Best if the index pins near today's level.", build: (a, s) => [{ side: "SELL", type: "PE", strike: a, lots: 1 }, { side: "SELL", type: "CE", strike: a, lots: 1 }, { side: "BUY", type: "PE", strike: a - 6 * s, lots: 1 }, { side: "BUY", type: "CE", strike: a + 6 * s, lots: 1 }] },
  { id: "long-straddle", name: "Long Straddle", view: "Volatile", risk: "Limited", summary: "Profit from a big move either way. Loses if the index stays still.", build: (a) => [{ side: "BUY", type: "CE", strike: a, lots: 1 }, { side: "BUY", type: "PE", strike: a, lots: 1 }] },
  { id: "long-strangle", name: "Long Strangle", view: "Volatile", risk: "Limited", summary: "Cheaper than a straddle; needs an even bigger move.", build: (a, s) => [{ side: "BUY", type: "CE", strike: a + 4 * s, lots: 1 }, { side: "BUY", type: "PE", strike: a - 4 * s, lots: 1 }] },
]

/* ---------------- positions ---------------- */

export interface Position {
  id: string
  contract: string
  side: Side
  lots: number
  lotSize: number
  entry: number
  ltp: number
  sl: number
  tp: number
}

// The four open paper positions shown in the shell's P&L bar (total derived from these rows).
export const POSITIONS: Position[] = [
  { id: "p1", contract: "NIFTY 15 Dec 24700 CE", side: "BUY", lots: 2, lotSize: 75, entry: 182.4, ltp: 196.25, sl: 160.5, tp: 228.0 },
  { id: "p2", contract: "NIFTY 15 Dec 24500 PE", side: "SELL", lots: 1, lotSize: 75, entry: 74.6, ltp: 68.15, sl: 95.0, tp: 40.0 },
  { id: "p3", contract: "BANKNIFTY 30 Dec 53000 CE", side: "BUY", lots: 1, lotSize: 35, entry: 612.0, ltp: 598.4, sl: 540.0, tp: 720.0 },
  { id: "p4", contract: "NIFTY 15 Dec 25000 CE", side: "SELL", lots: 1, lotSize: 75, entry: 62.9, ltp: 59.17, sl: 85.0, tp: 30.0 },
]

export function positionPnl(p: Position) {
  const qty = p.lots * p.lotSize
  const diff = p.side === "BUY" ? p.ltp - p.entry : p.entry - p.ltp
  return { pnl: diff * qty, pct: (diff / p.entry) * 100 }
}
