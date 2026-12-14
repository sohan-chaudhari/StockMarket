/** The auto-trade rules, defined once and read from the paper config by every page. */
import type { Config } from "../pages/paper/settings"

/* ---------------- trend strength (ADX) ---------------- */

export const ADX_GOOD_FROM = 30
export const ADX_STRETCHED_ABOVE = 44

export type TrendZone = "sideways" | "good" | "stretched"

export const trendZone = (adx: number): TrendZone => (adx < ADX_GOOD_FROM ? "sideways" : adx > ADX_STRETCHED_ABOVE ? "stretched" : "good")

export const TREND_WORDS: Record<TrendZone, string> = { sideways: "Sideways", good: "Good trend", stretched: "Stretched, may reverse" }

export const ADX_HELP = `ADX measures how strong the trend is, not its direction. Below ${ADX_GOOD_FROM} is often read as sideways, ${ADX_GOOD_FROM} to ${ADX_STRETCHED_ABOVE} as a good trend, above ${ADX_STRETCHED_ABOVE} as stretched.`

/* ---------------- entry window and trading days ---------------- */

const ENTRY_FROM = 10 * 60 + 15
const ENTRY_TO = 15 * 60
export const ENTRY_WINDOW = "10:15–15:00"

export const HOLIDAYS = [
  { date: "2026-12-25", title: "Christmas holiday" },
  { date: "2027-01-26", title: "Republic Day holiday" },
]

const IST_OFFSET = 330 * 60_000
const DAY = 86_400_000
const istMinutes = (ms: number) => Math.floor(((ms + IST_OFFSET) % DAY) / 60_000)
const isTradingDay = (ms: number) => {
  const d = new Date(ms + IST_OFFSET)
  return d.getUTCDay() % 6 !== 0 && !HOLIDAYS.some((h) => h.date === d.toISOString().slice(0, 10))
}

export const inEntryWindow = (ms: number) => isTradingDay(ms) && istMinutes(ms) >= ENTRY_FROM && istMinutes(ms) <= ENTRY_TO

/** The day the next entry window opens, e.g. "Fri, 11 Dec". */
export function nextEntryDay(ms: number) {
  let at = ms
  if (!isTradingDay(at) || istMinutes(at) > ENTRY_TO) do at += DAY
  while (!isTradingDay(at))
  return new Date(at).toLocaleDateString("en-IN", { weekday: "short", day: "numeric", month: "short", timeZone: "Asia/Kolkata" })
}

/* ---------------- would auto-trade take this call? ---------------- */

export function autoCheck(
  c: Config,
  s: { symbol: string; wait: boolean; score: number; adx: number; /** minutes after midnight IST */ minute: number; expiryDay: boolean },
): { take: boolean; text: string } {
  const no = (why: string) => ({ take: false, text: `Auto-trade skips this: ${why}.` })
  const minScore = s.expiryDay ? Math.max(c.min_signal_score, c.expiry_day_min_score) : c.min_signal_score
  if (!c.auto_execute_enabled) return no("it is switched off")
  if (s.symbol !== "NIFTY") return no("it runs on NIFTY only")
  if (s.wait) return no("there is no call to take")
  if (s.score < minScore) return no(`match score ${s.score} is below ${minScore}`)
  if (s.adx < ADX_GOOD_FROM) return no(`trend strength ${s.adx} is below ${ADX_GOOD_FROM}`)
  if (s.adx > ADX_STRETCHED_ABOVE) return no(`trend strength ${s.adx} is above ${ADX_STRETCHED_ABOVE}`)
  if (s.minute < ENTRY_FROM || s.minute > ENTRY_TO) return no(`it was outside the ${ENTRY_WINDOW} window`)
  return { take: true, text: "Passes the auto-trade rules for score, trend strength and time." }
}
