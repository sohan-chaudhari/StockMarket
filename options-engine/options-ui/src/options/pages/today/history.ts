/** Filters for the past-calls list, and the filter itself. */
import { TODAY } from "./candles"
import type { Signal } from "./data"

export type CallFilter = "all" | "BUY CALL" | "BUY PUT" | "WAIT"
export type ResultFilter = "all" | "won" | "lost" | "open"
export type Period = "all" | "today" | "week"

export interface PastFilters {
  call: CallFilter
  result: ResultFilter
  period: Period
}

export const NO_FILTERS: PastFilters = { call: "all", result: "all", period: "all" }

const WEEK_START = 6 // Mon 7 Dec

export function isFiltered(f: PastFilters) {
  return f.call !== "all" || f.result !== "all" || f.period !== "all"
}

export function filterCalls(signals: Signal[], f: PastFilters): Signal[] {
  return signals.filter((s) => {
    if (f.call !== "all" && s.call !== f.call) return false
    if (f.period === "today" && s.day !== TODAY) return false
    if (f.period === "week" && s.day < WEEK_START) return false
    if (f.result === "open") return s.outcome === "open"
    if (f.result === "won") return s.outcome !== "open" && (s.pnlPct ?? 0) > 0
    if (f.result === "lost") return s.outcome !== "open" && s.pnlPct !== null && s.pnlPct <= 0
    return true
  })
}
