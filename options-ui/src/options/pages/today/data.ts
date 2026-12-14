/**
 * The model's calls (latest + history). Every past result is worked out from the candles,
 * so the chart, the call panel and the history table always agree. Static, synthetic.
 */
import {
  EXPIRIES,
  blackScholes,
  smileIv,
  type OptType,
  type Underlying,
} from "@/data/mock"
import { weeklyExpiry } from "@/options/shared/expiry"
import {
  BARS_PER_DAY,
  DAYS,
  TODAY,
  barTime,
  buildCandles,
  buildZones,
  type Candle,
  type Zone,
} from "./candles"
import { SPECS, pillars, type Spec } from "./specs"

export type Call = "BUY CALL" | "BUY PUT" | "WAIT"
export type Outcome = "open" | "target" | "stop" | "time" | "skipped" | "logged"  // logged = engine call with no tracked result

export interface PriceLevel {
  index: number // index level
  premium: number // option price at that level
  why: string
}

export interface EntryTier {
  label: "Optimal" | "Chase" | "Pullback"
  premium: number
  /** % below (−) or above (+) the optimal price */
  offsetPct: number
  /** rough chance the order fills, % */
  fill: number
  why: string
}

export interface Pillar {
  label: string
  score: number
  max: number
  why: string
}

export interface Signal {
  id: string
  ts: number
  day: number
  bar: number
  when: string // "10 Dec, 14:15"
  call: Call
  type: OptType | null
  strike: number
  expiryLabel: string
  spotAt: number
  entry: number // option price when the call was made (0 for WAIT)
  now: number // price now (open call) or exit price
  stop: PriceLevel | null
  targets: PriceLevel[]
  /** Optimal / Chase / Pullback entry tiers (empty for WAIT). */
  entries: EntryTier[]
  targetsHit: number
  outcome: Outcome
  pnlPct: number | null
  score: number
  adx: number
  pillars: Pillar[]
}

const LAST_EXIT_BAR = 69 // 15:00 IST
const tick = (n: number) => Math.max(0.05, Math.round(n * 20) / 20)

const hhmm = (bar: number) => {
  const m = 9 * 60 + 15 + bar * 5
  return `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`
}

function makeSignal(
  u: Underlying,
  candles: Candle[],
  [day, bar, call, score, adx]: Spec
): Signal {
  const spotAt = candles[day * BARS_PER_DAY + bar].close
  const latest = day === TODAY && bar === SPECS[0][1]
  const exp = weeklyExpiry(Date.UTC(2026, DAYS[day].month, DAYS[day].day))
  const strike = Math.round(spotAt / u.step) * u.step
  const base = {
    id: `${u.symbol}-${day}-${bar}`,
    ts: barTime(day, bar),
    day,
    bar,
    when: `${DAYS[day].label}, ${hhmm(bar)}`,
    call,
    strike,
    expiryLabel: exp.label,
    spotAt,
    score,
    adx,
    pillars: pillars(call, score),
  }
  if (call === "WAIT")
    return {
      ...base,
      type: null,
      entry: 0,
      now: 0,
      stop: null,
      targets: [],
      entries: [],
      targetsHit: 0,
      outcome: "skipped",
      pnlPct: null,
    }

  const type: OptType = call === "BUY CALL" ? "CE" : "PE"
  const dir = type === "CE" ? 1 : -1
  const days = day === TODAY ? EXPIRIES[0].days : exp.days
  const iv = day === TODAY ? smileIv(u, strike) : u.atmIv
  const price = (S: number, left = days) =>
    tick(blackScholes(type, S, strike, left / 365, iv).price)
  const level = (steps: number, why: string): PriceLevel => {
    const index = spotAt + dir * steps * u.step
    return { index, premium: price(index), why }
  }
  const entry = price(spotAt)
  const stop = level(
    -1.4,
    dir > 0 ? "Below the last pullback low" : "Above the last bounce high"
  )
  const targets = [
    level(1.2, dir > 0 ? "Next small high" : "Next small low"),
    level(2.4, dir > 0 ? "Next bigger high" : "Next bigger low"),
    level(3.6, "Usual size of a full day's move"),
  ]
  const entries: EntryTier[] = [
    { label: "Optimal", premium: entry, offsetPct: 0, fill: 80, why: "Price when the call was made" },
    { label: "Chase", premium: tick(entry * 1.03), offsetPct: 3, fill: 95, why: "Pay up a little if it runs without you" },
    { label: "Pullback", premium: tick(entry * 0.93), offsetPct: -7, fill: 45, why: "Cheaper fill if price dips back first" },
  ]
  const plan = { ...base, type, entry, stop, targets, entries }
  if (latest) {
    const now = price(u.spot)
    return {
      ...plan,
      now,
      targetsHit: 0,
      outcome: "open",
      pnlPct: ((now - entry) / entry) * 100,
    }
  }

  let hit = 0
  let stopped = false
  let end = Math.min(LAST_EXIT_BAR, BARS_PER_DAY - 1)
  for (let b = bar + 1; b <= end; b++) {
    const c = candles[day * BARS_PER_DAY + b]
    if (dir > 0 ? c.low <= stop.index : c.high >= stop.index) {
      stopped = hit === 0
      end = b
      break
    }
    while (
      hit < 3 &&
      (dir > 0 ? c.high >= targets[hit].index : c.low <= targets[hit].index)
    )
      hit++
    if (hit === 3) end = b
  }
  const outcome: Outcome = stopped ? "stop" : hit > 0 ? "target" : "time"
  const now =
    outcome === "stop"
      ? stop.premium
      : outcome === "target"
        ? targets[hit - 1].premium
        : price(
            candles[day * BARS_PER_DAY + end].close,
            Math.max(days - 0.15, 0.15)
          )
  return {
    ...plan,
    now,
    targetsHit: hit,
    outcome,
    pnlPct: ((now - entry) / entry) * 100,
  }
}

export interface TodayData {
  candles: Candle[]
  zones: Zone[]
  signals: Signal[] // newest first
}

export function buildToday(u: Underlying): TodayData {
  const candles = buildCandles(u)
  return {
    candles,
    zones: buildZones(candles),
    signals: SPECS.map((s) => makeSignal(u, candles, s)),
  }
}
