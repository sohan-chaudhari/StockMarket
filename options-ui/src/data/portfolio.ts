/* eslint-disable @typescript-eslint/no-explicit-any -- backend replies are untyped JSON; fields are checked before use */
/**
 * Paper trading on the Options page, backed by OUR portfolio (the LEVERAGE backend).
 *
 * Option trades are ordinary positions in the site's paper account: the same
 * virtual balance, the same TP/SL engine, and they show on portfolio.html. The
 * backend fills every order at ITS OWN price for the contract (option chain /
 * AngelOne quote); the price shown here is only a preview.
 *
 *   place:  POST /api/trade/place-order   {ticker: "NIFTY15DEC2625900CE", position_type, quantity, ...}
 *   close:  POST /api/trade/close-position {position_id}
 *   SL/TP:  POST /api/trade/set-limits     {position_id, stop_loss, take_profit}
 *   lists:  GET  /api/portfolio/open-positions, /api/portfolio/closed-positions (options only shown here)
 *
 * Writes carry the site's CSRF double-submit token (/api/csrf-token -> X-CSRF-Token).
 */
import { useSyncExternalStore } from "react"
import type { Position, Side } from "./mock"

export interface ClosedOption {
  id: string
  symbol: string
  contract: string
  side: Side
  lots: number
  lotSize: number
  entry: number
  exit: number
  pnl: number
  pnlPct: number
  reason: string
  openedAt: number // epoch ms
  closedAt: number
}

export interface LivePosition extends Position {
  symbol: string // backend ticker, e.g. NIFTY15DEC2625900CE
  openedAt: number
}

const MONTHS = ["JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC"]
const REFRESH_MS = 10_000

/** Backend contract symbol: NIFTY + 15DEC26 + 25900 + CE. */
export function contractSymbol(underlying: string, expiryIso: string, strike: number, type: "CE" | "PE"): string {
  const [y, m, d] = expiryIso.split("-").map(Number)
  const k = Number.isInteger(strike) ? String(strike) : String(strike)
  return `${underlying.toUpperCase()}${String(d).padStart(2, "0")}${MONTHS[m - 1]}${String(y).slice(-2)}${k}${type}`
}

/* ---------------- store ---------------- */

let version = 0
let signedIn: boolean | null = null // null = not known yet
let open: LivePosition[] = []
let closed: ClosedOption[] = []
let loadedAt = 0
let balance: number | null = null
let started = false
const listeners = new Set<() => void>()
const bump = () => {
  version++
  listeners.forEach((l) => l())
}
export function usePortfolioVersion() {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l)
      return () => listeners.delete(l)
    },
    () => version,
  )
}

/** true: signed in, trades go to our portfolio. false: not signed in. null: still checking. */
export const portfolioSignedIn = () => signedIn
export const portfolioPositions = () => open
export const portfolioClosed = () => closed
export const portfolioLoadedAt = () => loadedAt
/** Cash available in the site paper account (₹), or null until loaded. */
export const portfolioBalance = () => balance

const num = (v: any): number | null => (v === null || v === undefined || v === "" || !Number.isFinite(Number(v)) ? null : Number(v))
const ms = (v: any) => {
  const t = Date.parse(String(v || ""))
  return Number.isFinite(t) ? t : Date.now()
}

function toOpen(p: any): LivePosition | null {
  if (p?.instrument !== "OPTION") return null
  const lotSize = num(p.lot_size) || 1
  const qty = num(p.quantity) || 0
  const entry = num(p.entry_price) || 0
  return {
    id: String(p.id),
    symbol: String(p.ticker),
    contract: String(p.stock_name || p.ticker),
    side: p.position_type === "SHORT" ? "SELL" : "BUY",
    lots: Math.round(qty / lotSize),
    lotSize,
    entry,
    ltp: num(p.current_price) || entry,
    sl: num(p.stop_loss) ?? 0,
    tp: num(p.take_profit) ?? 0,
    openedAt: ms(p.created_at),
  }
}

function toClosed(p: any): ClosedOption | null {
  if (p?.instrument !== "OPTION") return null
  const lotSize = num(p.lot_size) || 1
  const qty = num(p.quantity) || 0
  const entry = num(p.entry_price) || 0
  const exit = num(p.closing_price) ?? entry
  const side: Side = p.position_type === "SHORT" ? "SELL" : "BUY"
  const dir = side === "BUY" ? 1 : -1
  return {
    id: String(p.id),
    symbol: String(p.ticker),
    contract: String(p.stock_name || p.ticker),
    side,
    lots: Math.round(qty / lotSize),
    lotSize,
    entry,
    exit,
    pnl: num(p.realized_pnl) ?? dir * (exit - entry) * qty,
    pnlPct: entry > 0 ? ((dir * (exit - entry)) / entry) * 100 : 0,
    reason: String(p.exit_reason || p.close_type || "MANUAL_CLOSE"),
    openedAt: ms(p.created_at),
    closedAt: ms(p.closed_at),
  }
}

async function getJson(path: string) {
  const r = await fetch(path, { credentials: "same-origin", headers: { Accept: "application/json" } })
  if (r.status === 401 || r.status === 403) {
    signedIn = false
    throw new Error("not signed in")
  }
  if (!r.ok) throw new Error(`${path}: ${r.status}`)
  return r.json()
}

let csrf: string | null = null
async function csrfToken(force = false): Promise<string> {
  if (csrf && !force) return csrf
  const d = await getJson("/api/csrf-token")
  csrf = String(d?.csrf_token || "")
  return csrf
}

async function post(path: string, body: unknown): Promise<any> {
  const send = async (token: string) =>
    fetch(path, {
      method: "POST",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json", Accept: "application/json", "X-CSRF-Token": token },
      body: JSON.stringify(body),
    })
  let r = await send(await csrfToken())
  if (r.status === 403) r = await send(await csrfToken(true)) // stale token: fetch a new one once
  const data = await r.json().catch(() => null)
  if (r.status === 401) signedIn = false
  if (!r.ok) {
    const d = data?.detail
    const msg = typeof d === "string" ? d : d?.message || data?.message || `Request failed (${r.status})`
    throw new Error(msg)
  }
  return data
}

export async function refreshPortfolio(full = true): Promise<void> {
  try {
    const rows = await getJson("/api/portfolio/open-positions")
    open = (Array.isArray(rows) ? rows : []).map(toOpen).filter((p): p is LivePosition => p !== null)
    signedIn = true
    if (full) {
      const done = await getJson("/api/portfolio/closed-positions?page=1&limit=100")
      closed = (Array.isArray(done) ? done : []).map(toClosed).filter((p): p is ClosedOption => p !== null)
      const sum = await getJson("/api/portfolio/summary")
      balance = num(sum?.balance ?? sum?.virtual_balance)
    }
    loadedAt = Date.now()
  } catch {
    /* keep the last lists; signedIn is set by getJson on 401 */
  }
  bump()
}

/** Start polling (idempotent). Prices refresh every 10 s; history with every action. */
export function startPortfolio() {
  if (started) return
  started = true
  void refreshPortfolio(true)
  setInterval(() => {
    if (document.visibilityState !== "hidden" && signedIn !== false) void refreshPortfolio(false)
  }, REFRESH_MS)
}

/* ---------------- actions ---------------- */

export interface OptionOrder {
  underlying: string
  expiryIso: string // "2026-12-15"
  strike: number
  type: "CE" | "PE"
  side: Side // BUY -> LONG, SELL -> SHORT
  lots: number
  lotSize: number
  sl?: number | null
  tp?: number | null
  limit?: number | null // set for a LIMIT order
  previewPrice?: number | null // shown price; the server ignores it
}

/** Places the order in our portfolio. Resolves with the backend reply; throws with its message. */
export async function placeOptionOrder(o: OptionOrder) {
  const ticker = contractSymbol(o.underlying, o.expiryIso, o.strike, o.type)
  const body: Record<string, unknown> = {
    ticker,
    position_type: o.side === "SELL" ? "SHORT" : "LONG",
    quantity: Math.round(o.lots) * o.lotSize,
    entry_price: o.previewPrice && o.previewPrice > 0 ? o.previewPrice : 1, // ignored: the server fills at its own price
    client_order_id: `opt-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`,
  }
  if (o.sl && o.sl > 0) body.stop_loss = o.sl
  if (o.tp && o.tp > 0) body.take_profit = o.tp
  if (o.limit && o.limit > 0) {
    body.order_type = "LIMIT"
    body.limit_price = o.limit
  }
  const r = await post("/api/trade/place-order", body)
  await refreshPortfolio(true)
  return { ...r, ticker }
}

export async function closeOptionPosition(id: string, previewPrice?: number) {
  const r = await post("/api/trade/close-position", { position_id: Number(id), closing_price: previewPrice && previewPrice > 0 ? previewPrice : 1 })
  await refreshPortfolio(true)
  return r
}

export async function setOptionLimits(id: string, sl: number | null, tp: number | null) {
  const r = await post("/api/trade/set-limits", { position_id: Number(id), stop_loss: sl && sl > 0 ? sl : null, take_profit: tp && tp > 0 ? tp : null })
  await refreshPortfolio(false)
  return r
}
