/** One row shape for every order, whatever stage it is at. */
import { positionPnl, type Position } from "@/data/mock"
import { EXIT_LABELS, TODAY, istDay, type PendingOrder, type Source, type TraceEvent } from "./data"
import { traceFor, type TraceTarget } from "./TraceSheet"
import { metaFor, type PaperState } from "./store"

export type Status = "pending" | "open" | "closed" | "cancelled"

export interface OrderRow {
  id: string
  contract: string
  status: Status
  side: "BUY" | "SELL"
  source: Source
  lots: number
  lotSize: number
  /** Fill price, or null while the order is unfilled. */
  entry: number | null
  limit: number | null
  /** Live price for open and pending orders, exit price for closed ones. */
  last: number | null
  sl: number
  tp: number
  trailing: boolean
  pnl: number | null
  pnlPct: number | null
  note: string
  at: number
  events: TraceEvent[]
}

export function openRows(state: PaperState, positions: Position[]): OrderRow[] {
  return positions.map((p) => {
    const m = metaFor(state.meta, p.id)
    const { pnl, pct } = positionPnl(p)
    return {
      id: p.id,
      contract: p.contract,
      status: "open",
      side: p.side,
      source: m.source,
      lots: p.lots,
      lotSize: p.lotSize,
      entry: p.entry,
      limit: null,
      last: p.ltp,
      sl: p.sl,
      tp: p.tp,
      trailing: m.trailing,
      pnl,
      pnlPct: pct,
      note: "",
      at: m.openedAt,
      events: m.events,
    }
  })
}

const pendingRow = (o: PendingOrder): OrderRow => ({
  id: o.id,
  contract: o.contract,
  status: o.status,
  side: "BUY",
  source: o.source,
  lots: o.lots,
  lotSize: o.lotSize,
  entry: null,
  limit: o.limit,
  last: o.last,
  sl: o.sl,
  tp: o.tp,
  trailing: false,
  pnl: null,
  pnlPct: null,
  note: o.note,
  at: o.placedAt,
  events: [
    { at: o.placedAt, kind: "order", title: o.source === "ALGO" ? "Auto-trade placed a limit order" : "You placed a limit order", detail: `Buy at ₹${o.limit.toFixed(2)} or better.` },
    ...(o.status === "cancelled" ? [{ at: o.placedAt + 300_000, kind: "exit" as const, title: "Cancelled", detail: o.note }] : []),
  ],
})

/** Open and pending orders, then today's closed and cancelled ones, newest first. */
export function orderRows(state: PaperState, positions: Position[]): OrderRow[] {
  const closed = state.closed
    .filter((t) => istDay(t.exitAt) === TODAY)
    .map((t): OrderRow => ({
      id: t.id,
      contract: t.contract,
      status: "closed",
      side: t.side,
      source: t.source,
      lots: t.lots,
      lotSize: t.lotSize,
      entry: t.entry,
      limit: null,
      last: t.exit,
      sl: t.sl,
      tp: t.tp,
      trailing: t.trailing,
      pnl: t.pnl,
      pnlPct: t.pnlPct,
      note: EXIT_LABELS[t.reason].label,
      at: t.entryAt,
      events: state.meta[t.id] ? [...state.meta[t.id].events, traceFor(t).at(-1)!] : traceFor(t),
    }))
  return [...openRows(state, positions), ...state.pending.map(pendingRow), ...closed].sort((a, b) => b.at - a.at)
}

export const traceTarget = (r: OrderRow): TraceTarget => ({
  title: r.contract,
  subtitle: `${r.source === "ALGO" ? "Auto-trade" : "Manual"} · ${r.side === "BUY" ? "bought" : "sold"} ${r.lots} lot${r.lots > 1 ? "s" : ""} · trade history, step by step`,
  events: r.events,
})
