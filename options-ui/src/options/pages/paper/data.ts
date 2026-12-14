/**
 * Synthetic paper-account data (deterministic: seeded, no Math.random / Date.now).
 * "Now" is Thu 10 Dec 2026, 15:45 IST, market closed.
 */

import { weeklyExpiry } from "../../shared/expiry"

export type Source = "ALGO" | "MANUAL"
export type ExitReason =
  | "TARGET_HIT"
  | "SL_HIT"
  | "BREAKEVEN_HIT"
  | "TRAILING_SL_HIT"
  | "HOLD_PROFIT_EXIT"
  | "HOLD_TIMEOUT"
  | "SIGNAL_FLIP"
  | "TREND_EXHAUSTION_EXIT"
  | "EOD_SQUARE_OFF"
  | "EXPIRY_DAY_AUTO_CLOSE"
  | "MAX_LOSS_EXIT"
  | "BLIND_CLOSE"
  | "MANUAL_CLOSE"

export const EXIT_LABELS: Record<ExitReason, { label: string; help: string }> = {
  TARGET_HIT: { label: "Target hit", help: "Price reached the profit target." },
  SL_HIT: { label: "Stop-loss hit", help: "Price reached the stop-loss." },
  BREAKEVEN_HIT: { label: "Breakeven stop", help: "The stop had moved up to the entry price and was hit." },
  TRAILING_SL_HIT: { label: "Trailing stop", help: "The stop that follows the price locked in part of the gain." },
  HOLD_PROFIT_EXIT: { label: "Profit taken: signal went quiet", help: "The signal went quiet while the trade was far enough towards target." },
  HOLD_TIMEOUT: { label: "Signal timed out", help: "The signal stayed quiet for too long." },
  SIGNAL_FLIP: { label: "Signal reversed", help: "A strong signal appeared in the opposite direction." },
  TREND_EXHAUSTION_EXIT: { label: "Trend ran out", help: "The trend became overstretched, so the trade was closed." },
  EOD_SQUARE_OFF: { label: "End of day", help: "Closed before the market shut." },
  EXPIRY_DAY_AUTO_CLOSE: { label: "Expiry-day close", help: "Closed automatically on expiry day." },
  MAX_LOSS_EXIT: { label: "Max loss per trade", help: "The open loss crossed your per-trade limit." },
  BLIND_CLOSE: { label: "No live price", help: "The price feed was lost for too long." },
  MANUAL_CLOSE: { label: "Closed by you", help: "You closed it by hand." },
}

export interface Trade {
  id: string
  contract: string
  side: "BUY" | "SELL"
  source: Source
  lots: number
  lotSize: number
  entry: number
  exit: number
  sl: number
  tp: number
  pnl: number
  pnlPct: number
  reason: ExitReason
  entryAt: number // ms
  exitAt: number // ms
  trailing: boolean
  score: number | null
}

export interface TraceEvent {
  at: number
  kind: "signal" | "order" | "fill" | "stop" | "exit"
  title: string
  detail: string
}

export interface PositionMeta {
  source: Source
  openedAt: number
  trailing: boolean
  events: TraceEvent[]
}

export interface PendingOrder {
  id: string
  contract: string
  status: "pending" | "cancelled"
  source: Source
  lots: number
  lotSize: number
  limit: number
  last: number
  sl: number // 0 = not set
  tp: number // 0 = not set
  placedAt: number
  note: string
}

export const START_CAPITAL = 1_000_000
export const NIFTY_LOT = 75

const IST_OFFSET = 330 * 60_000
/** Epoch ms for a wall-clock time in India. Months are 0-based. */
export const ist = (y: number, m: number, d: number, hh: number, mm: number) => Date.UTC(y, m, d, hh, mm) - IST_OFFSET
export const NOW = ist(2026, 11, 10, 15, 45)
/** YYYY-MM-DD in India. */
export const istDay = (ms: number) => new Date(ms + IST_OFFSET).toISOString().slice(0, 10)
export const TODAY = istDay(NOW)

export const fmtTime = (ms: number) =>
  new Date(ms).toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit", hour12: false, timeZone: "Asia/Kolkata" })
export const fmtDate = (ms: number) =>
  new Date(ms).toLocaleDateString("en-IN", { day: "2-digit", month: "short", timeZone: "Asia/Kolkata" })
export const fmtDateTime = (ms: number) => `${fmtDate(ms)}, ${fmtTime(ms)}`

/** The sample "latest signal" the auto-trade checklist is judged against. */
export const SIGNAL = {
  symbol: "NIFTY",
  label: "Buy 24750 CE",
  score: 82,
  trend: 33.5,
  mood: "Trending up",
  rewardRisk: 1.6,
  premium: 148.5,
  confirmations: 1,
  at: ist(2026, 11, 10, 15, 25),
}

function seeded(seed: number) {
  let s = seed >>> 0
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0
    return s / 4294967296
  }
}

const tick = (n: number) => Math.round(n * 20) / 20

/** reason → [weight, lowest %, highest %] profit on the premium */
const OUTCOMES: [ExitReason, number, number, number][] = [
  ["TARGET_HIT", 10, 18, 30],
  ["SL_HIT", 28, -15, -12],
  ["BREAKEVEN_HIT", 12, -1.5, 1.5],
  ["TRAILING_SL_HIT", 9, 4, 13],
  ["HOLD_PROFIT_EXIT", 8, 6, 14],
  ["HOLD_TIMEOUT", 8, -8, 3],
  ["SIGNAL_FLIP", 10, -10, 5],
  ["TREND_EXHAUSTION_EXIT", 7, -4, 14],
  ["EOD_SQUARE_OFF", 5, -6, 8],
  ["MANUAL_CLOSE", 5, -5, 10],
]

interface Draft {
  day: [number, number, number]
  time: [number, number]
  held: number
  strike: number
  type: "CE" | "PE"
  side: "BUY" | "SELL"
  source: Source
  lots: number
  entry: number
  gain: number
  reason: ExitReason
}

function toTrade(d: Draft, i: number): Trade {
  const [y, m, day] = d.day
  const entryAt = ist(y, m, day, d.time[0], d.time[1])
  const expLabel = weeklyExpiry(Date.UTC(y, m, day)).label
  const dir = d.side === "BUY" ? 1 : -1
  const sl = tick(d.entry * (1 - dir * 0.14))
  const tp = tick(d.entry * (1 + dir * 0.28))
  // The stop and target close the trade, so no exit can be past either of them.
  const free = tick(d.entry * (1 + (dir * d.gain) / 100))
  const exit = d.reason === "TARGET_HIT" ? tp : d.reason === "SL_HIT" ? sl : Math.min(Math.max(free, Math.min(sl, tp)), Math.max(sl, tp))
  const qty = d.lots * NIFTY_LOT
  return {
    id: `t${i}`,
    contract: `NIFTY ${expLabel} ${d.strike} ${d.type}`,
    side: d.side,
    source: d.source,
    lots: d.lots,
    lotSize: NIFTY_LOT,
    entry: d.entry,
    exit,
    sl,
    tp,
    pnl: Math.round(dir * (exit - d.entry) * qty * 100) / 100,
    pnlPct: ((dir * (exit - d.entry)) / d.entry) * 100,
    reason: d.reason,
    entryAt,
    exitAt: entryAt + d.held * 60_000,
    trailing: d.reason === "TRAILING_SL_HIT" || d.reason === "BREAKEVEN_HIT",
    score: d.source === "ALGO" ? 85 + (i % 14) : null,
  }
}

function buildHistory(): Trade[] {
  const rand = seeded(20261210)
  const total = OUTCOMES.reduce((a, o) => a + o[1], 0)
  const drafts: Draft[] = []
  for (let ms = Date.UTC(2026, 9, 19); ms < Date.UTC(2026, 11, 10); ms += 86_400_000) {
    const d = new Date(ms)
    if (d.getUTCDay() === 0 || d.getUTCDay() === 6) continue
    const n = Math.floor(rand() * 3.4)
    for (let k = 0; k < n; k++) {
      let r = rand() * total
      const o = OUTCOMES.find((x) => (r -= x[1]) <= 0) ?? OUTCOMES[0]
      drafts.push({
        day: [d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()],
        time: [10 + k * 2, 15 + Math.floor(rand() * 40)],
        held: 3 + Math.floor(rand() * 75),
        strike: 24200 + 50 * Math.floor(rand() * 17),
        type: rand() > 0.45 ? "CE" : "PE",
        side: rand() > 0.86 ? "SELL" : "BUY",
        source: rand() > 0.22 ? "ALGO" : "MANUAL",
        lots: 1 + Math.floor(rand() * 3),
        entry: tick(60 + rand() * 160),
        gain: o[2] + rand() * (o[3] - o[2]),
        reason: o[0],
      })
    }
  }
  const today: [number, number, number] = [2026, 11, 10]
  drafts.push(
    { day: today, time: [10, 22], held: 18, strike: 24650, type: "CE", side: "BUY", source: "ALGO", lots: 2, entry: 162.4, gain: 11.2, reason: "TRAILING_SL_HIT" },
    { day: today, time: [11, 48], held: 9, strike: 24700, type: "PE", side: "BUY", source: "ALGO", lots: 1, entry: 118.0, gain: -12.4, reason: "SL_HIT" },
    { day: today, time: [13, 6], held: 34, strike: 24700, type: "CE", side: "BUY", source: "MANUAL", lots: 1, entry: 141.25, gain: 8.6, reason: "MANUAL_CLOSE" },
  )
  return drafts.map(toTrade).sort((a, b) => b.exitAt - a.exitAt)
}

export const HISTORY: Trade[] = buildHistory()

const seedMeta = (source: Source, openedAt: number, price: number, sl: number, tp: number, score?: number): PositionMeta => ({
  source,
  openedAt,
  trailing: false,
  events: [
    source === "ALGO"
      ? { at: openedAt - 60_000, kind: "signal", title: "Signal confirmed", detail: `Match score ${score ?? 88}, confirmed twice in a row.` }
      : { at: openedAt - 20_000, kind: "order", title: "You placed the order", detail: "Manual paper order." },
    { at: openedAt, kind: "fill", title: "Filled", detail: `Filled at ₹${price.toFixed(2)}.` },
    { at: openedAt + 1_000, kind: "stop", title: "Stop-loss and target set", detail: `Stop-loss ₹${sl.toFixed(2)}, target ₹${tp.toFixed(2)}.` },
  ],
})

/** Extra facts about the four seeded open positions (see POSITIONS in the shared mock). */
export const SEED_META: Record<string, PositionMeta> = {
  p1: seedMeta("ALGO", ist(2026, 11, 10, 14, 12), 182.4, 160.5, 228, 91),
  p2: seedMeta("ALGO", ist(2026, 11, 9, 13, 40), 74.6, 95, 40, 87),
  p3: seedMeta("MANUAL", ist(2026, 11, 9, 11, 5), 612, 540, 720),
  p4: seedMeta("ALGO", ist(2026, 11, 10, 12, 31), 62.9, 85, 30, 89),
}

export const SEED_PENDING: PendingOrder[] = [
  { id: "o2", contract: "NIFTY 15 Dec 24800 CE", status: "pending", source: "MANUAL", lots: 2, lotSize: NIFTY_LOT, limit: 92.0, last: 108.35, sl: 74, tp: 128, placedAt: ist(2026, 11, 10, 14, 50), note: "Fills when the price falls to your limit." },
  { id: "o1", contract: "NIFTY 15 Dec 24600 PE", status: "cancelled", source: "ALGO", lots: 1, lotSize: NIFTY_LOT, limit: 96.5, last: 84.2, sl: 82, tp: 130, placedAt: ist(2026, 11, 10, 11, 15), note: "Open interest did not confirm within 5 minutes." },
]
