/**
 * Synthetic 5-minute candles for the last ten sessions, ending exactly at the index's spot.
 * Seeded, so the chart and every past call computed from it are the same on each load.
 */
import type { Underlying } from "@/data/mock"

export interface Candle {
  time: number // unix seconds
  open: number
  high: number
  low: number
  close: number
}

export interface Zone {
  kind: "buy" | "sell" | "gap"
  label: string
  low: number
  high: number
  from: number
}

export const BARS_PER_DAY = 75 // 09:15 to 15:30
export const TODAY = 9

/** Trading days, as [month index, day] of 2026. */
export const DAYS: { label: string; month: number; day: number }[] = [
  { label: "27 Nov", month: 10, day: 27 },
  { label: "30 Nov", month: 10, day: 30 },
  { label: "1 Dec", month: 11, day: 1 },
  { label: "2 Dec", month: 11, day: 2 },
  { label: "3 Dec", month: 11, day: 3 },
  { label: "4 Dec", month: 11, day: 4 },
  { label: "7 Dec", month: 11, day: 7 },
  { label: "8 Dec", month: 11, day: 8 },
  { label: "9 Dec", month: 11, day: 9 },
  { label: "10 Dec", month: 11, day: 10 },
]

// Day closes relative to yesterday's close (today closes at spot).
const CLOSES = [0.002, 0.009, 0.014, 0.0172, 0.006, 0.001, -0.005, -0.002, 0]

export const barTime = (day: number, bar: number) =>
  Date.UTC(2026, DAYS[day].month, DAYS[day].day, 3, 45) / 1000 + bar * 300

function seeded(seed: number) {
  let s = seed >>> 0
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0
    return s / 4294967296
  }
}

type Key = [bar: number, price: number]

export function buildCandles(u: Underlying): Candle[] {
  const rand = seeded(Math.round(u.spot * 13) + u.step)
  const out: Candle[] = []
  let prev = u.prevClose * 1.002
  for (let d = 0; d <= TODAY; d++) {
    const close = d === TODAY ? u.spot : u.prevClose * (1 + CLOSES[d])
    const open =
      d === TODAY ? u.prevClose * 1.0008 : prev + (rand() - 0.5) * u.step * 0.6
    const m = close - open
    let keys: Key[]
    if (d === TODAY) {
      // Dip, one sharp push up (leaves a gap), then a steady climb.
      const f = (x: number) => open + m * x
      keys = [
        [0, f(0.03)],
        [6, f(0.14)],
        [9, f(-0.02)],
        [10, f(0.5)],
        [11, f(0.63)],
        [20, f(0.54)],
        [30, f(0.78)],
        [42, f(0.68)],
        [52, f(0.88)],
        [58, f(0.82)],
        [60, f(0.9)],
        [66, f(1.13)],
        [74, close],
      ]
    } else if (d === 4) {
      // 3 Dec: rejected near the highs, then a fast fall.
      const f = (x: number) => open + u.step * x
      keys = [
        [0, f(0.1)],
        [5, f(0.9)],
        [7, f(0.7)],
        [8, f(-1.8)],
        [10, f(-2.4)],
        [30, f(-3.4)],
        [48, f(-3)],
        [74, close],
      ]
    } else {
      const at = (b: number): Key => [
        b,
        open + (m * b) / 74 + (rand() - 0.5) * u.step * 4,
      ]
      keys = [
        [0, open + (rand() - 0.5) * u.step * 0.3],
        at(14),
        at(30),
        at(46),
        at(60),
        [74, close],
      ]
    }
    let last = open
    for (let k = 1; k < keys.length; k++) {
      const [a, pa] = keys[k - 1]
      const [b, pb] = keys[k]
      for (let i = k === 1 ? a : a + 1; i <= b; i++) {
        const noise = i === a || i === b ? 0 : (rand() - 0.5) * u.spot * 0.0006
        const c = pa + ((pb - pa) * (i - a)) / (b - a) + noise
        const wick = u.spot * 0.00025
        out.push({
          time: barTime(d, i),
          open: last,
          high: Math.max(last, c) + rand() * wick,
          low: Math.min(last, c) - rand() * wick,
          close: c,
        })
        last = c
      }
    }
    prev = last
  }
  return out
}

/** Buy zone = last candles before today's push up; sell zone = last candles before the 3 Dec fall. */
export function buildZones(candles: Candle[]): Zone[] {
  const at = (day: number, bar: number) => candles[day * BARS_PER_DAY + bar]
  return [
    {
      kind: "buy",
      label: "Buy zone",
      low: at(TODAY, 9).low,
      high: at(TODAY, 9).high,
      from: at(TODAY, 9).time,
    },
    {
      kind: "gap",
      label: "Gap zone",
      low: at(TODAY, 9).high,
      high: at(TODAY, 11).low,
      from: at(TODAY, 9).time,
    },
    {
      kind: "sell",
      label: "Sell zone",
      low: at(4, 7).low,
      high: Math.max(at(4, 6).high, at(4, 7).high),
      from: at(4, 6).time,
    },
  ]
}

export type Timeframe = "5m" | "15m" | "1h"

const GROUP: Record<Timeframe, number> = { "5m": 1, "15m": 3, "1h": 12 }

/** Roll 5-minute candles up, never across a day boundary. Buckets start at 09:15 IST, by time
 *  (not by position), so real data with missing bars still groups correctly. */
export function aggregate(candles: Candle[], tf: Timeframe): Candle[] {
  const n = GROUP[tf]
  if (n === 1) return candles
  const size = n * 300
  const out: Candle[] = []
  let key = NaN
  for (const c of candles) {
    const ist = c.time + 19800
    const dayStart = ist - (ist % 86400) + 9 * 3600 + 15 * 60 // 09:15 IST, as IST seconds
    const k = dayStart + Math.floor((ist - dayStart) / size) * size - 19800
    if (k !== key) {
      key = k
      out.push({ ...c, time: k })
    } else {
      const g = out[out.length - 1]
      g.high = Math.max(g.high, c.high)
      g.low = Math.min(g.low, c.low)
      g.close = c.close
    }
  }
  return out
}
