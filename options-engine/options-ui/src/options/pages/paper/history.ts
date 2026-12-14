/** Filtering and CSV export of closed trades. */
import { parseContract } from "./derive"
import { EXIT_LABELS, NOW, TODAY, fmtDateTime, istDay, type ExitReason, type Trade } from "./data"

export interface Filters {
  period: "all" | "today" | "7" | "30"
  source: "all" | "ALGO" | "MANUAL"
  result: "all" | "win" | "loss"
  type: "all" | "CE" | "PE"
  reason: "all" | ExitReason
}

export const NO_FILTERS: Filters = { period: "all", source: "all", result: "all", type: "all", reason: "all" }

export function filterTrades(trades: Trade[], f: Filters) {
  return trades.filter((t) => {
    if (f.period === "today" && istDay(t.exitAt) !== TODAY) return false
    if ((f.period === "7" || f.period === "30") && NOW - t.exitAt > Number(f.period) * 86_400_000) return false
    if (f.source !== "all" && t.source !== f.source) return false
    if (f.result !== "all" && t.pnl > 0 !== (f.result === "win")) return false
    if (f.type !== "all" && parseContract(t.contract)?.type !== f.type) return false
    return f.reason === "all" || t.reason === f.reason
  })
}

export function downloadCsv(trades: Trade[]) {
  const head = ["Opened (IST)", "Closed (IST)", "Contract", "Side", "Source", "Lots", "Quantity", "Entry", "Exit", "P&L", "P&L %", "Exit reason", "Held (min)"]
  const lines = trades.map((t) => [
    fmtDateTime(t.entryAt),
    fmtDateTime(t.exitAt),
    t.contract,
    t.side,
    t.source,
    t.lots,
    t.lots * t.lotSize,
    t.entry.toFixed(2),
    t.exit.toFixed(2),
    t.pnl.toFixed(2),
    t.pnlPct.toFixed(2),
    EXIT_LABELS[t.reason].label,
    Math.round((t.exitAt - t.entryAt) / 60_000),
  ])
  const csv = [head, ...lines].map((row) => row.map((v) => `"${String(v).replace(/"/g, '""')}"`).join(",")).join("\r\n")
  const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }))
  const a = document.createElement("a")
  a.href = url
  a.download = `paper-trades-${TODAY}.csv`
  a.click()
  URL.revokeObjectURL(url)
}
