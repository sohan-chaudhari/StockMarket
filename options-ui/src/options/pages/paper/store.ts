/** In-memory paper account. Survives tab and page switches, resets on reload. */
import { useSyncExternalStore } from "react"
import type { Position } from "@/data/mock"
import { HISTORY, NOW, SEED_META, SEED_PENDING, type PendingOrder, type PositionMeta, type TraceEvent, type Trade, type ExitReason } from "./data"
import { DEFAULT_CONFIG, type Config } from "./settings"
import type { ClosedOption, LivePosition } from "@/data/portfolio"

export interface PaperState {
  config: Config
  closed: Trade[] // newest first
  pending: PendingOrder[]
  meta: Record<string, PositionMeta>
  /** Set by "Reset baseline": the account value then, and how many trades had closed. */
  peakAtReset: { value: number; closed: number } | null
  /** IST date on which the user chose to keep trading after the daily profit target. */
  targetOverrideDay: string | null
}

let state: PaperState = {
  config: DEFAULT_CONFIG,
  closed: HISTORY,
  pending: SEED_PENDING,
  meta: SEED_META,
  peakAtReset: null,
  targetOverrideDay: null,
}

const listeners = new Set<() => void>()
const subscribe = (l: () => void) => {
  listeners.add(l)
  return () => {
    listeners.delete(l)
  }
}

export function setPaper(patch: (s: PaperState) => Partial<PaperState>) {
  state = { ...state, ...patch(state) }
  listeners.forEach((l) => l())
}

export const usePaper = () => useSyncExternalStore(subscribe, () => state)

let seq = 0
export const nextId = (prefix: string) => `${prefix}-new-${++seq}`

/** Positions added from other pages have no extra facts yet. */
export const metaFor = (meta: Record<string, PositionMeta>, id: string): PositionMeta =>
  meta[id] ?? { source: "MANUAL", openedAt: NOW, trailing: false, events: [] }

export function addEvent(id: string, event: Omit<TraceEvent, "at">) {
  setPaper((s) => {
    const m = metaFor(s.meta, id)
    return { meta: { ...s.meta, [id]: { ...m, events: [...m.events, { at: NOW, ...event }] } } }
  })
}

/** Move a position into history (the caller removes it from the open list). */
export function recordClose(p: Position, reason: ExitReason = "MANUAL_CLOSE") {
  setPaper((s) => {
    const m = metaFor(s.meta, p.id)
    const dir = p.side === "BUY" ? 1 : -1
    const trade: Trade = {
      id: p.id,
      contract: p.contract,
      side: p.side,
      source: m.source,
      lots: p.lots,
      lotSize: p.lotSize,
      entry: p.entry,
      exit: p.ltp,
      sl: p.sl,
      tp: p.tp,
      pnl: dir * (p.ltp - p.entry) * p.lots * p.lotSize,
      pnlPct: ((dir * (p.ltp - p.entry)) / p.entry) * 100,
      reason,
      entryAt: m.openedAt,
      exitAt: NOW,
      trailing: m.trailing,
      score: null,
    }
    return { closed: [trade, ...s.closed] }
  })
}

const REASON: Record<string, ExitReason> = {
  TP_HIT: "TARGET_HIT",
  SL_HIT: "SL_HIT",
  EXPIRY: "EXPIRY_DAY_AUTO_CLOSE",
}

/**
 * Live mode: the paper store mirrors the signed-in user's REAL option trades from our
 * portfolio (closed trades, open-position facts) and drops the sample pending orders.
 */
export function syncFromPortfolio(open: LivePosition[], done: ClosedOption[]) {
  const closedTrades: Trade[] = done.map((t) => ({
    id: t.id,
    contract: t.contract,
    side: t.side,
    source: "MANUAL",
    lots: t.lots,
    lotSize: t.lotSize,
    entry: t.entry,
    exit: t.exit,
    sl: 0,
    tp: 0,
    pnl: t.pnl,
    pnlPct: t.pnlPct,
    reason: REASON[t.reason] ?? "MANUAL_CLOSE",
    entryAt: t.openedAt,
    exitAt: t.closedAt,
    trailing: false,
    score: null,
  }))
  const meta: Record<string, PositionMeta> = {}
  for (const p of open) {
    meta[p.id] = state.meta[p.id] ?? { source: "MANUAL", openedAt: p.openedAt, trailing: false, events: [{ at: p.openedAt, kind: "fill", title: "Opened in your portfolio", detail: `${p.side === "BUY" ? "Bought" : "Sold"} ${p.lots * p.lotSize} at ₹${p.entry.toFixed(2)}.` }] }
  }
  setPaper(() => ({ closed: closedTrades, pending: [], meta }))
}
