/** Dealer exposure by strike, gamma flip level and the "big money score", all derived from the chain. */
import { blackScholes, type ChainRow, type Expiry, type MarketRead, type Underlying } from "@/data/mock"
import { buildDirection, classify, sum, type Tone } from "../common"

export type Greek = "gamma" | "delta" | "vanna" | "charm" | "theta" | "vega"

export interface StrikeValue {
  strike: number
  call: number
  put: number
}

/** Rupee exposure per strike for each greek (calls and puts separately). */
export function exposures(u: Underlying, exp: Expiry, chain: ChainRow[]): Record<Greek, StrikeValue[]> {
  const T = exp.days / 365
  const out: Record<Greek, StrikeValue[]> = { gamma: [], delta: [], vanna: [], charm: [], theta: [], vega: [] }
  for (const r of chain) {
    const one = (side: "CE" | "PE") => {
      const leg = side === "CE" ? r.ce : r.pe
      const iv = leg.iv / 100
      const notional = leg.oi * u.spot
      return {
        // puts count as negative gamma: the usual "dealers long calls, short puts" convention
        gamma: (side === "CE" ? 1 : -1) * leg.gamma * notional * u.spot * 0.01,
        delta: leg.delta * notional,
        vanna: (blackScholes(side, u.spot, r.strike, T, iv + 0.01).delta - leg.delta) * notional,
        charm: (blackScholes(side, u.spot, r.strike, T - 1 / 365, iv).delta - leg.delta) * notional,
        theta: leg.theta * leg.oi,
        vega: leg.vega * leg.oi,
      }
    }
    const c = one("CE")
    const p = one("PE")
    for (const g of Object.keys(out) as Greek[]) out[g].push({ strike: r.strike, call: c[g], put: p[g] })
  }
  return out
}

export const totals = (rows: StrikeValue[]) => {
  const call = sum(rows.map((r) => r.call))
  const put = sum(rows.map((r) => r.put))
  return { call, put, net: call + put }
}

export interface Vote {
  name: string
  tone: Tone
  strength: number
  reason: string
}

export interface DealerView {
  score: number // -10 .. +10
  signal: Tone
  confidence: number
  votes: Vote[]
  breakdown: { agreement: number; evidence: number; base: number; volume: number; concentration: number; netOi: number }
  regime: "calm" | "amplify" | "balanced"
  pin: number | null
}

export function dealerView(u: Underlying, exp: Expiry, chain: ChainRow[], read: MarketRead, gamma: StrikeValue[]): DealerView {
  const legs = chain.flatMap((r) => [
    { side: "CE" as const, ...r.ce },
    { side: "PE" as const, ...r.pe },
  ])
  const weigh = (t: Tone) => sum(legs.filter((l) => buildDirection(classify(l.oiChg, l.chg), l.side) === t).map((l) => Math.abs(l.oiChg)))
  const bull = weigh("up")
  const bear = weigh("down")
  const lean = (bull - bear) / Math.max(1, bull + bear)

  const prevPcr = sum(chain.map((r) => r.pe.oi - r.pe.oiChg)) / sum(chain.map((r) => r.ce.oi - r.ce.oiChg))
  const pcrChg = read.pcr - prevPcr
  const indexUp = u.spot >= u.prevClose
  const trendNeutral = Math.abs(pcrChg) < 0.01 || pcrChg > 0 === indexUp

  const position = (u.spot - read.support) / Math.max(1, read.resistance - read.support)
  const pain = u.spot - read.maxPain
  let pin: number | null = null
  if (exp.days <= 2) {
    const near = chain.filter((r) => Math.abs(r.strike - u.spot) / u.spot <= 0.02)
    pin = near.reduce((a, b) => (b.ce.gamma * b.ce.oi + b.pe.gamma * b.pe.oi > a.ce.gamma * a.ce.oi + a.pe.gamma * a.pe.oi ? b : a), near[0])?.strike ?? null
  }
  const f = (n: number) => Math.round(n).toLocaleString("en-IN")
  const vote = (name: string, dir: number, strength: number, reason: string): Vote => ({
    name,
    tone: dir > 0 ? "up" : dir < 0 ? "down" : "watch",
    strength: dir === 0 ? 0 : strength,
    reason,
  })

  const votes: Vote[] = [
    vote("Price and OI action", Math.abs(lean) < 0.2 ? 0 : Math.sign(lean), Math.abs(lean) * 3, `${Math.round(((lean + 1) / 2) * 100)}% of today's OI activity reads bullish`),
    vote(
      "Put/Call trend",
      trendNeutral ? 0 : -Math.sign(pcrChg),
      Math.min(2.5, Math.abs(pcrChg) * 20),
      trendNeutral ? "Moving with the index, so it adds nothing" : `Put/Call ratio ${pcrChg > 0 ? "rose" : "fell"} ${Math.abs(pcrChg).toFixed(2)} against the index`,
    ),
    vote(
      "Floor and ceiling",
      position < 0.45 ? 1 : position > 0.55 ? -1 : 0,
      Math.min(2, Math.abs(0.5 - position) * 4),
      position < 0.45 ? `Close to the floor ${f(read.support)}` : position > 0.55 ? `Close to the ceiling ${f(read.resistance)}` : "Mid-way between floor and ceiling",
    ),
    vote("Expiry pull", Math.abs(pain) < u.step ? 0 : -Math.sign(pain), 0.4, `Minor: index is ${f(Math.abs(pain))} pts ${pain >= 0 ? "above" : "below"} max pain`),
    vote("Pin magnet", pin === null ? 0 : Math.sign(pin - u.spot), 1.5, pin === null ? "Only counts in the last 2 days before expiry" : `Heavy gamma at ${f(pin)}, often read as pulling price there`),
  ]

  const up = sum(votes.filter((v) => v.tone === "up").map((v) => v.strength))
  const down = sum(votes.filter((v) => v.tone === "down").map((v) => v.strength))
  const score = Math.max(-10, Math.min(10, up - down))
  const agreement = up + down ? Math.max(up, down) / (up + down) : 0
  const evidence = votes.filter((v) => v.tone !== "watch").length / votes.length
  const base = 100 * agreement * (0.4 + 0.6 * evidence)
  const volume = 0.06
  const topShare = Math.max(...chain.map((r) => r.ce.oi + r.pe.oi)) / sum(chain.map((r) => r.ce.oi + r.pe.oi))
  const concentration = topShare > 0.1 ? -0.04 : 0.03
  const netOi = Math.sign(lean) === Math.sign(score) ? 0.08 : -0.08

  const t = totals(gamma)
  const gross = Math.abs(t.call) + Math.abs(t.put)
  return {
    score,
    signal: score > 1.5 ? "up" : score < -1.5 ? "down" : "watch",
    confidence: Math.max(0, Math.min(100, base * (1 + volume + concentration + netOi))),
    votes,
    breakdown: { agreement, evidence, base, volume, concentration, netOi },
    regime: t.net / gross > 0.05 ? "calm" : t.net / gross < -0.05 ? "amplify" : "balanced",
    pin,
  }
}
