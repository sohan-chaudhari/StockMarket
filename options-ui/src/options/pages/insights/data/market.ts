/** Synthetic futures open interest and FII / DII activity. "Now" is Thu 10 Dec 2026, market closed. */
import type { Underlying } from "@/data/mock"
import { seeded } from "./session"

/** The last `n` weekdays up to and including 10 Dec 2026, oldest first. */
export function tradingDays(n: number) {
  const out: Date[] = []
  const d = new Date(Date.UTC(2026, 11, 10))
  while (out.length < n) {
    if (d.getUTCDay() !== 0 && d.getUTCDay() !== 6) out.unshift(new Date(d))
    d.setUTCDate(d.getUTCDate() - 1)
  }
  return out
}

export const dayLabel = (d: Date) => d.toLocaleDateString("en-IN", { day: "numeric", month: "short", timeZone: "UTC" })

/* ---------------- futures ---------------- */

export interface FuturePoint {
  day: string
  time: string
  oi: number
  price: number
}

const FUTURE_OI: Record<string, number> = { NIFTY: 16_400_000, BANKNIFTY: 3_150_000 }
const SLOTS = 25 // 15-minute readings per session, 09:30 to 15:30

/** Only NIFTY and BANKNIFTY futures OI is tracked; others return null. */
export function futuresSeries(u: Underlying): FuturePoint[] | null {
  const base = FUTURE_OI[u.symbol]
  if (!base) return null
  const rand = seeded(Math.round(u.spot) * 11)
  const days = tradingDays(10)
  const n = days.length * SLOTS
  const basis = u.spot * 0.0034
  const prevEnd = n - SLOTS - 1
  const walk = [0]
  for (let i = 1; i < n; i++) walk.push(walk[i - 1] + (rand() - 0.5) * u.spot * 0.0011)
  // pin yesterday's close and today's close to the index values
  const startAdj = u.prevClose - walk[prevEnd]
  const endAdj = u.spot - walk[n - 1]
  let oi = base * 0.93
  return walk.map((w, i) => {
    const t = i <= prevEnd ? 0 : (i - prevEnd) / SLOTS
    const price = w + startAdj + (endAdj - startAdj) * t + basis
    const slot = i % SLOTS
    const jump = i === n - 7 ? base * 0.026 : 0 // a block of fresh positions at 14:00 today
    oi += base * ((rand() - 0.44) * 0.0016) + jump
    const mins = 9 * 60 + 30 + slot * 15
    return {
      day: dayLabel(days[Math.floor(i / SLOTS)]),
      time: `${String(Math.floor(mins / 60)).padStart(2, "0")}:${String(mins % 60).padStart(2, "0")}`,
      oi: Math.round(oi),
      price: Math.round(price * 20) / 20,
    }
  })
}

export const SLOTS_PER_DAY = SLOTS

/* ---------------- FII / DII ---------------- */

export interface FlowDay {
  date: string
  fii: number // ₹ crore, cash market net
  dii: number
}

export function fiiDiiHistory(): FlowDay[] {
  const rand = seeded(4242)
  const days = tradingDays(40)
  const recent = [
    [-2140, 1760], [-1385, 1490], [-610, 920], [455, 260], [1280, -340], [-290, 615], [905, 120], [1842.6, 486.2],
  ]
  return days.map((d, i) => {
    const r = recent[i - (days.length - recent.length)]
    return {
      date: dayLabel(d),
      fii: r ? r[0] : Math.round((rand() - 0.52) * 5200),
      dii: r ? r[1] : Math.round((rand() - 0.42) * 3600),
    }
  })
}

/** FII derivatives net for the latest session, ₹ crore. */
export const FII_SEGMENTS = [
  { label: "Index futures", value: 1124.5 },
  { label: "Index options", value: -2210.8 },
  { label: "Stock futures", value: 658.4 },
  { label: "Stock options", value: -92.1 },
]

export type Instrument = "futures" | "calls" | "puts"

export interface Participant {
  name: string
  long: number // contracts
  short: number
  netChg: number // change in (long − short) today
}

export const POSITIONS_BY_PARTY: Record<Instrument, Participant[]> = {
  futures: [
    { name: "FII", long: 168_400, short: 121_900, netChg: 14_850 },
    { name: "DII", long: 64_200, short: 38_700, netChg: 2_310 },
    { name: "Pro", long: 41_300, short: 52_600, netChg: -4_120 },
    { name: "Retail", long: 212_500, short: 273_200, netChg: -13_040 },
  ],
  calls: [
    { name: "FII", long: 812_000, short: 698_000, netChg: 42_600 },
    { name: "DII", long: 18_400, short: 2_100, netChg: 350 },
    { name: "Pro", long: 1_064_000, short: 1_231_000, netChg: -61_200 },
    { name: "Retail", long: 2_485_000, short: 2_448_000, netChg: 18_250 },
  ],
  puts: [
    { name: "FII", long: 644_000, short: 786_000, netChg: -38_900 },
    { name: "DII", long: 42_800, short: 1_300, netChg: 1_120 },
    { name: "Pro", long: 986_000, short: 1_118_000, netChg: -24_400 },
    { name: "Retail", long: 2_231_000, short: 1_999_000, netChg: 62_180 },
  ],
}
