import { isLiveFeed } from "@/data/live"
import { portfolioBalance } from "@/data/portfolio"
import { EXPIRIES, UNDERLYINGS, blackScholes, positionPnl, smileIv, type OptType, type Position } from "@/data/mock"
import { istDay, START_CAPITAL, TODAY, type Trade } from "./data"

/* ---------------- contracts ---------------- */

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"]

/** "NIFTY 15 Dec 24700 CE" → parts. Returns null for anything else. */
export function parseContract(contract: string) {
  const m = contract.match(/^(\w+) (\d{1,2}) (\w{3}) (\d+) (CE|PE)$/)
  if (!m) return null
  const month = MONTHS.indexOf(m[3])
  if (month < 0) return null
  const days = Math.round((Date.UTC(month === 11 ? 2026 : 2027, month, Number(m[2])) - Date.UTC(2026, 11, 10)) / 86_400_000)
  return { symbol: m[1], strike: Number(m[4]), type: m[5] as OptType, days: Math.max(0, days) }
}

export const expiryShort = (id: string) => (EXPIRIES.find((e) => e.id === id) ?? EXPIRIES[0]).label.split(", ")[1]

/* ---------------- account ---------------- */

/** Money tied up by one open position: premium paid, or margin less premium received. */
function blockedBy(p: Position) {
  const qty = p.lots * p.lotSize
  if (p.side === "BUY") return p.entry * qty
  const strike = parseContract(p.contract)?.strike ?? 0
  return Math.max(0, strike * qty * 0.15 - p.entry * qty)
}

export function account(positions: Position[], closed: Trade[]) {
  const realised = closed.reduce((a, t) => a + t.pnl, 0)
  const unrealised = positions.reduce((a, p) => a + positionPnl(p).pnl, 0)
  const blocked = positions.reduce((a, p) => a + blockedBy(p), 0)
  // Live: the site paper account. Its balance already excludes the money in open
  // trades (charged when a trade opens), and "today" is the real IST date.
  const cash = isLiveFeed() ? portfolioBalance() : null
  const day = cash !== null ? istDay(Date.now()) : TODAY
  const today = closed.filter((t) => istDay(t.exitAt) === day).reduce((a, t) => a + t.pnl, 0)
  const wins = closed.filter((t) => t.pnl > 0).length
  const cost = positions.reduce((a, p) => a + p.entry * p.lots * p.lotSize, 0)
  return {
    realised,
    unrealised,
    blocked,
    available: cash !== null ? cash : START_CAPITAL + realised - blocked,
    equity: cash !== null ? cash + cost + unrealised : START_CAPITAL + realised + unrealised,
    today,
    startOfDay: START_CAPITAL + realised - today,
    wins,
    losses: closed.length - wins,
    winRate: closed.length ? (wins / closed.length) * 100 : 0,
  }
}

/* ---------------- performance ---------------- */

export type Period = "daily" | "weekly" | "monthly"

function periodKey(ms: number, period: Period) {
  const day = istDay(ms)
  if (period === "daily") return day
  if (period === "monthly") return day.slice(0, 7)
  const d = new Date(`${day}T00:00:00Z`)
  d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7)) // Monday of that week
  return d.toISOString().slice(0, 10)
}

export function periodLabel(key: string, period: Period) {
  const d = new Date(`${key.length === 7 ? `${key}-01` : key}T00:00:00Z`)
  const opts: Intl.DateTimeFormatOptions = period === "monthly" ? { month: "short", year: "2-digit" } : { day: "2-digit", month: "short" }
  return d.toLocaleDateString("en-IN", { ...opts, timeZone: "UTC" })
}

/** Booked P&L per period, with the running account value and the fall from its peak. */
export function series(closed: Trade[], period: Period) {
  const byKey = new Map<string, { pnl: number; trades: number; wins: number }>()
  for (const t of [...closed].sort((a, b) => a.exitAt - b.exitAt)) {
    const k = periodKey(t.exitAt, period)
    const row = byKey.get(k) ?? { pnl: 0, trades: 0, wins: 0 }
    row.pnl += t.pnl
    row.trades += 1
    row.wins += t.pnl > 0 ? 1 : 0
    byKey.set(k, row)
  }
  let equity = START_CAPITAL
  let peak = START_CAPITAL
  return [...byKey].map(([key, r]) => {
    equity += r.pnl
    peak = Math.max(peak, equity)
    return { key, label: periodLabel(key, period), ...r, equity: Math.round(equity), drawdown: ((equity - peak) / peak) * 100 }
  })
}

export function performance(closed: Trade[]) {
  const ordered = [...closed].sort((a, b) => a.exitAt - b.exitAt)
  const wins = ordered.filter((t) => t.pnl > 0)
  const losses = ordered.filter((t) => t.pnl <= 0)
  const gross = wins.reduce((a, t) => a + t.pnl, 0)
  const lost = -losses.reduce((a, t) => a + t.pnl, 0)

  let winRun = 0
  let lossRun = 0
  let maxWinRun = 0
  let maxLossRun = 0
  let equity = START_CAPITAL
  let peak = START_CAPITAL
  let maxDrawdown = 0
  for (const t of ordered) {
    winRun = t.pnl > 0 ? winRun + 1 : 0
    lossRun = t.pnl > 0 ? 0 : lossRun + 1
    maxWinRun = Math.max(maxWinRun, winRun)
    maxLossRun = Math.max(maxLossRun, lossRun)
    equity += t.pnl
    peak = Math.max(peak, equity)
    maxDrawdown = Math.max(maxDrawdown, ((peak - equity) / peak) * 100)
  }

  const daily = series(closed, "daily").map((d) => d.pnl / START_CAPITAL)
  const mean = daily.reduce((a, v) => a + v, 0) / (daily.length || 1)
  const sd = Math.sqrt(daily.reduce((a, v) => a + (v - mean) ** 2, 0) / Math.max(1, daily.length - 1))

  return {
    count: ordered.length,
    wins: wins.length,
    losses: losses.length,
    winRate: ordered.length ? (wins.length / ordered.length) * 100 : 0,
    total: gross - lost,
    profitFactor: lost > 0 ? gross / lost : null,
    sharpe: daily.length > 1 && sd > 0 ? (mean / sd) * Math.sqrt(252) : null,
    avgWin: wins.length ? gross / wins.length : null,
    avgLoss: losses.length ? -lost / losses.length : null,
    best: ordered.length ? Math.max(...ordered.map((t) => t.pnl)) : null,
    worst: ordered.length ? Math.min(...ordered.map((t) => t.pnl)) : null,
    maxWinRun,
    maxLossRun,
    maxDrawdown,
    avgHold: ordered.length ? Math.round(ordered.reduce((a, t) => a + (t.exitAt - t.entryAt) / 60_000, 0) / ordered.length) : null,
  }
}

/* ---------------- greeks ---------------- */

export interface GreekRow {
  symbol: string
  positions: number
  delta: number
  gamma: number
  theta: number // ₹ per day
  vega: number // ₹ per 1 volatility point
  perPercent: number // ₹ for a 1% index move up (delta only)
}

export function netGreeks(positions: Position[]): GreekRow[] {
  const rows = new Map<string, GreekRow>()
  for (const p of positions) {
    const c = parseContract(p.contract)
    const u = UNDERLYINGS.find((x) => x.symbol === c?.symbol)
    if (!c || !u) continue
    const g = blackScholes(c.type, u.spot, c.strike, c.days / 365, smileIv(u, c.strike))
    const q = (p.side === "BUY" ? 1 : -1) * p.lots * p.lotSize
    const row = rows.get(u.symbol) ?? { symbol: u.symbol, positions: 0, delta: 0, gamma: 0, theta: 0, vega: 0, perPercent: 0 }
    row.positions += 1
    row.delta += g.delta * q
    row.gamma += g.gamma * q
    row.theta += g.theta * q
    row.vega += g.vega * q
    row.perPercent += g.delta * q * u.spot * 0.01
    rows.set(u.symbol, row)
  }
  return [...rows.values()]
}
