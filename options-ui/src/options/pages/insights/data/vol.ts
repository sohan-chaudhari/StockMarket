/** Synthetic implied-volatility history and skew, consistent with the chain and the page's IV rank. */
import type { ChainRow, Underlying } from "@/data/mock"
import { dayLabel, tradingDays } from "./market"
import { seeded } from "./session"

export interface IvPoint {
  label: string
  iv: number // percent
}

export interface IvData {
  current: number
  low: number
  high: number
  rank: number
  percentile: number
  history: IvPoint[]
  today: IvPoint[]
  /** Last reading against the average of the 5 before it. */
  reference: number
  changePct: number
  regime: "Rising" | "Falling" | "Stable"
}

export function ivData(u: Underlying, chain: ChainRow[], rankPct: number): IvData {
  const atm = chain.reduce((a, r) => (Math.abs(r.strike - u.spot) < Math.abs(a.strike - u.spot) ? r : a))
  const current = (atm.ce.iv + atm.pe.iv) / 2
  const rank = rankPct / 100
  const range = current * 0.9
  const low = current - rank * range
  const high = low + range
  const rand = seeded(Math.round(u.spot * 13))

  const n = 250
  let x = 0
  const walk: number[] = []
  for (let i = 0; i < n; i++) {
    x = x * 0.97 + (rand() - 0.5)
    walk.push(x)
  }
  const min = Math.min(...walk)
  const max = Math.max(...walk)
  const unit = walk.map((w) => (w - min) / (max - min))
  const sorted = [...unit].sort((a, b) => a - b)
  const pivot = sorted[Math.floor(n * 0.43)]
  // map so the series spans low..high and today's level sits at `rank`
  const map = (v: number) => (v <= pivot ? (v / pivot) * rank : rank + ((v - pivot) / (1 - pivot)) * (1 - rank))
  const values = unit.map((v, i) => {
    const blend = Math.max(0, (i - (n - 16)) / 15) // glide into today's value
    return low + map(v * (1 - blend) + pivot * blend) * range
  })
  values[n - 1] = current

  const dates = tradingDays(n)
  const history = values.map((iv, i) => ({ label: dayLabel(dates[i]), iv }))
  const today = Array.from({ length: 75 }, (_, i) => {
    const p = i / 74
    const mins = 9 * 60 + 15 + i * 5
    const iv = current * (1 + 0.045 * (1 - p) ** 2 + (rand() - 0.5) * 0.012 * (1 - p ** 6))
    return { label: `${String(Math.floor(mins / 60)).padStart(2, "0")}:${String(mins % 60).padStart(2, "0")}`, iv: i === 74 ? current : iv }
  })
  const reference = today.slice(-6, -1).reduce((s, p) => s + p.iv, 0) / 5
  const changePct = ((current - reference) / reference) * 100

  return {
    current,
    low,
    high,
    rank: rankPct,
    percentile: (values.filter((v) => v < current).length / n) * 100,
    history,
    today,
    reference,
    changePct,
    regime: changePct > 2 ? "Rising" : changePct < -2 ? "Falling" : "Stable",
  }
}

export interface Skew {
  atm: number
  strikes: number[]
  /** IV of out-of-the-money puts (below the index) and calls (above it). */
  puts: (number | null)[]
  calls: (number | null)[]
  otmPut: { strike: number; iv: number }
  otmCall: { strike: number; iv: number }
  skewPct: number
  type: "Steep" | "Flat" | "Inverted"
}

export function skewData(u: Underlying, chain: ChainRow[]): Skew {
  const atmIndex = chain.reduce((best, r, i) => (Math.abs(r.strike - u.spot) < Math.abs(chain[best].strike - u.spot) ? i : best), 0)
  const atm = (chain[atmIndex].ce.iv + chain[atmIndex].pe.iv) / 2
  const wing = (offset: number) => chain[Math.max(0, Math.min(chain.length - 1, atmIndex + offset))]
  const otmPut = { strike: wing(-6).strike, iv: wing(-6).pe.iv }
  const otmCall = { strike: wing(6).strike, iv: wing(6).ce.iv }
  const skewPct = ((otmPut.iv - atm) / atm) * 100
  return {
    atm,
    strikes: chain.map((r) => r.strike),
    puts: chain.map((r, i) => (i <= atmIndex ? r.pe.iv : null)),
    calls: chain.map((r, i) => (i >= atmIndex ? r.ce.iv : null)),
    otmPut,
    otmCall,
    skewPct,
    type: skewPct > 5 ? "Steep" : skewPct < -3 ? "Inverted" : "Flat",
  }
}
