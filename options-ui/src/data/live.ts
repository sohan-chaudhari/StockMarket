/**
 * Live market data for the Options UI, from the LEVERAGE backend (same origin):
 *
 *   GET  /api/options/underlyings              lot sizes, which indices have options
 *   GET  /api/options/expiries?underlying=X    real expiry dates
 *   GET  /api/options/chain?underlying&expiry  CE/PE LTP, OI, volume, IV, bid/ask, Greeks (AngelOne)
 *   POST /api/live-prices                      index spot + previous close
 *
 * Shape: the rest of the app was written against the synchronous lists in
 * `mock.ts` (EXPIRIES, UNDERLYINGS) and synchronous chain builders. To avoid
 * rewriting every page, this module UPDATES THOSE LISTS IN PLACE when live data
 * arrives and bumps a version number; OptionsProvider re-renders on the version,
 * so every page reads real values on its next render.
 *
 * When the backend can't be reached (e.g. `vite` dev without the backend) the
 * lists keep their sample values and `feed().state` is "sample", which the
 * header shows. Nothing here ever invents a market value: fields the backend
 * does not send (option price change until it sends prev_close, OI change) are 0
 * and reported in `feed().missing`.
 */
import { useSyncExternalStore } from "react"
import { EXPIRIES, UNDERLYINGS, blackScholes, type ChainRow, type Expiry, type Leg, type OptType, type Underlying } from "./mock"

export type FeedState = "loading" | "live" | "stale" | "sample"

export interface Feed {
  state: FeedState
  /** When the active chain was last fetched (ms epoch), null before the first fetch. */
  updatedAt: number | null
  /** Provider time of the active chain ("as_of" / fetched-at), as the backend sent it. */
  asOf: string | null
  /** Fields the backend does not send yet; shown as 0 in the UI. */
  missing: string[]
  error: string | null
}

const CHAIN_WINDOW = 30 // strikes either side of the spot: the wide chain views show ±30
const CHAIN_REFRESH_MS = 20_000 // the backend caches the chain 20 s; asking faster buys nothing
const OTHER_CHAIN_MAX_AGE_MS = 60_000 // a non-active expiry viewed on another tab
const SPOT_REFRESH_MS = 2_000 // in-memory on the backend (latest AngelOne tick), cheap to ask

const DAY_MS = 86_400_000
const WEEKDAY = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"]
const MONTH = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"]

interface ChainEntry {
  rows: ChainRow[]
  fetchedAt: number
  asOf: string | null
  stale: boolean
}

let version = 0
let feedState: Feed = { state: "loading", updatedAt: null, asOf: null, missing: [], error: null }
let started = false
/** Resolves once the index list and live spot prices are in: a chain priced before
 *  that would take its ATM strike (and ATM IV) from the sample spot. */
let markReady: () => void = () => undefined
const ready = new Promise<void>((resolve) => (markReady = resolve))
let active = { symbol: "NIFTY", expiryId: "" }
const expiriesBySymbol = new Map<string, Expiry[]>()
const chains = new Map<string, ChainEntry>()
const inflight = new Set<string>()
const listeners = new Set<() => void>()

const key = (symbol: string, expiryId: string) => `${symbol}|${expiryId}`

/** False only when this index's expiry list is loaded and does not contain the id. */
const validExpiry = (symbol: string, expiryId: string) => {
  const list = expiriesBySymbol.get(symbol)
  return !!expiryId && (!list || list.some((e) => e.id === expiryId))
}

function bump() {
  version++
  listeners.forEach((l) => l())
}

function setFeed(patch: Partial<Feed>) {
  feedState = { ...feedState, ...patch }
  bump()
}

export function feed(): Feed {
  return feedState
}

/** True while the page shows backend data (live or the last good snapshot). */
export const isLiveFeed = () => feedState.state === "live" || feedState.state === "stale"

/** True when the live chain carries no OI change, so "added today" figures would all read 0. */
export const noOiChange = () => isLiveFeed() && feedState.missing.includes("OI change")
/** IST "HH:MM" the day's OI baseline was first taken (OI change is measured since then). */
let oiSinceAt: string | null = null
export const oiSince = () => (isLiveFeed() ? oiSinceAt : null)

/** Re-render on every live update. Returns the current version number. */
export function useLiveVersion(): number {
  return useSyncExternalStore(
    (cb) => {
      listeners.add(cb)
      return () => listeners.delete(cb)
    },
    () => version,
  )
}

/* ---------------- fetch helpers ---------------- */

async function getJson(url: string, init?: RequestInit): Promise<any> {
  const res = await fetch(url, { credentials: "same-origin", ...init })
  if (!res.ok) throw new Error(`${res.status} ${url.split("?")[0]}`)
  return res.json()
}

/* ---------------- mapping ---------------- */

/** Calendar days from today (IST) to an expiry date "YYYY-MM-DD"; 0 on expiry day. */
export function daysTo(expiryId: string, now = Date.now()): number {
  const ist = new Date(now + 5.5 * 3600_000)
  const today = Date.UTC(ist.getUTCFullYear(), ist.getUTCMonth(), ist.getUTCDate())
  const [y, m, d] = expiryId.split("-").map(Number)
  return Math.max(0, Math.round((Date.UTC(y, m - 1, d) - today) / DAY_MS))
}

/** Backend expiry dates → the app's Expiry shape. The last expiry of a month is the monthly. */
export function toExpiries(ids: string[], now = Date.now()): Expiry[] {
  const sorted = [...ids].filter((s) => /^\d{4}-\d{2}-\d{2}$/.test(s)).sort()
  return sorted.map((id, i) => {
    const [y, m, d] = id.split("-").map(Number)
    const dt = new Date(Date.UTC(y, m - 1, d))
    const next = sorted[i + 1]
    const monthly = !next || next.slice(0, 7) !== id.slice(0, 7)
    return {
      id,
      label: `${WEEKDAY[dt.getUTCDay()]}, ${d} ${MONTH[m - 1]}`,
      days: daysTo(id, now),
      kind: monthly ? "Monthly" : "Weekly",
    }
  })
}

const n = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null)

/**
 * One backend chain side → Leg. OI and volume arrive as QUANTITY; the app works in
 * contracts, so they are divided by the lot size. Returns null when the side has no price.
 */
export function toLeg(side: any, type: OptType, u: Underlying, strike: number, days: number): Leg | null {
  if (!side) return null
  const ltp = n(side.ltp)
  if (ltp === null) return null
  const lot = u.lotSize || 1
  const prev = n(side.prev_close)
  const g = side.greeks ?? side
  return {
    ltp,
    chg: prev !== null && prev > 0 ? ltp - prev : 0,
    chgPct: prev !== null && prev > 0 ? ((ltp - prev) / prev) * 100 : 0,
    oi: Math.round((n(side.oi) ?? 0) / lot),
    // Change since the start of the trading day (the backend keeps a day-open OI
    // baseline). The backend's `oi_change` is per-fetch (seconds), so it is not used.
    oiChg: Math.round((n(side.oi_day_change) ?? 0) / lot),
    iv: n(side.iv) ?? 0,
    delta: n(g.delta) ?? 0,
    theta: n(g.theta) ?? 0,
    gamma: n(g.gamma) ?? 0,
    vega: n(g.vega) ?? 0,
    volume: Math.round((n(side.volume) ?? 0) / lot),
    bid: n(side.bid) ?? ltp,
    ask: n(side.ask) ?? ltp,
    // model price at the ATM IV, like the sample data (a model value, not a quote)
    theo: Math.max(0.05, blackScholes(type, u.spot, strike, Math.max(days, 0) / 365, u.atmIv).price),
  }
}

/** Backend chain payload → ChainRow[] (strikes missing either side's price are left out). */
export function toRows(payload: any, u: Underlying, days: number): ChainRow[] {
  const rows: ChainRow[] = []
  for (const s of payload?.strikes ?? []) {
    const strike = n(s?.strike)
    if (strike === null) continue
    const ce = toLeg(s.ce, "CE", u, strike, days)
    const pe = toLeg(s.pe, "PE", u, strike, days)
    if (ce && pe) rows.push({ strike, ce, pe })
  }
  return rows.sort((a, b) => a.strike - b.strike)
}

/** Strike step = smallest gap between consecutive strikes. */
export function stepOf(rows: ChainRow[], fallback: number): number {
  let step = Infinity
  for (let i = 1; i < rows.length; i++) {
    const d = rows[i].strike - rows[i - 1].strike
    if (d > 0 && d < step) step = d
  }
  return Number.isFinite(step) ? step : fallback
}

/** ATM IV as a decimal (mean of CE/PE IV at the strike nearest spot). */
export function atmIvOf(rows: ChainRow[], spot: number): number | null {
  if (!rows.length) return null
  const atm = rows.reduce((a, r) => (Math.abs(r.strike - spot) < Math.abs(a.strike - spot) ? r : a))
  const ivs = [atm.ce.iv, atm.pe.iv].filter((v) => v > 0)
  return ivs.length ? ivs.reduce((a, b) => a + b, 0) / ivs.length / 100 : null
}

/* ---------------- loaders ---------------- */

function underlying(symbol: string) {
  return UNDERLYINGS.find((x) => x.symbol === symbol)
}

/** Replace a list's contents without changing the array object other modules hold. */
function replaceInPlace<T>(arr: T[], items: T[]) {
  arr.splice(0, arr.length, ...items)
}

async function loadUnderlyings() {
  const data = await getJson("/api/options/underlyings")
  const list: any[] = (data?.underlyings ?? []).filter((x: any) => x?.has_expiries)
  if (!list.length) throw new Error("no option underlyings")
  const next: Underlying[] = []
  for (const x of list) {
    const sym = String(x.underlying)
    const known = underlying(sym)
    const base: Underlying = known ?? { symbol: sym, name: sym, spot: 0, prevClose: 0, step: 50, lotSize: 1, atmIv: 0.13 }
    if (n(x.lot_size)) base.lotSize = x.lot_size
    next.push(base)
  }
  replaceInPlace(UNDERLYINGS, next) // e.g. drops FINNIFTY: the backend has no options for it
}

async function loadSpots() {
  const syms = UNDERLYINGS.map((u) => u.symbol)
  const data = await getJson("/api/live-prices", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ tickers: syms }),
  })
  let changed = false
  for (const u of UNDERLYINGS) {
    const q = data?.[u.symbol]
    const spot = n(q?.current_price ?? q?.current)
    const prev = n(q?.prev_close)
    if (spot && spot > 0 && spot !== u.spot) {
      u.spot = spot
      changed = true
    }
    if (prev && prev > 0 && prev !== u.prevClose) {
      u.prevClose = prev
      changed = true
    }
  }
  if (changed) {
    for (const u of UNDERLYINGS) applySpot(u.symbol)
    bump()
  }
}

async function loadExpiries(symbol: string) {
  const data = await getJson(`/api/options/expiries?underlying=${encodeURIComponent(symbol)}`)
  const list = toExpiries(data?.expiries ?? [])
  if (!list.length) throw new Error(`no expiries for ${symbol}`)
  expiriesBySymbol.set(symbol, list)
  if (symbol === active.symbol) replaceInPlace(EXPIRIES, list)
}

async function loadChain(symbol: string, expiryId: string) {
  const k = key(symbol, expiryId)
  if (inflight.has(k)) return
  inflight.add(k)
  try {
    await ready
    const u = underlying(symbol)
    if (!u || !validExpiry(symbol, expiryId)) return // e.g. a NIFTY weekly asked for BANKNIFTY
    const qs = `underlying=${encodeURIComponent(symbol)}&expiry=${encodeURIComponent(expiryId)}&window=${CHAIN_WINDOW}`
    const data = await getJson(`/api/options/chain?${qs}`)
    if (data?.mock) throw new Error("backend is in mock mode")
    const rows = toRows(data, u, daysTo(expiryId))
    if (!rows.length) throw new Error("empty chain")
    const isActive = symbol === active.symbol && expiryId === active.expiryId
    if (isActive) {
      u.step = stepOf(rows, u.step)
      const iv = atmIvOf(rows, u.spot)
      if (iv) u.atmIv = iv
    }
    const entry: ChainEntry = { rows, fetchedAt: Date.now(), asOf: data?.provider_fetched_at ?? data?.as_of ?? null, stale: !!data?.stale }
    chains.set(k, entry)
    if (isActive) {
      const missing: string[] = []
      if (!rows.some((r) => r.ce.chg !== 0 || r.pe.chg !== 0)) missing.push("option price change")
      oiSinceAt = typeof data?.oi_day_baseline_at === "string" ? data.oi_day_baseline_at : null
      if (!oiSinceAt) missing.push("OI change")
      setFeed({ state: entry.stale ? "stale" : "live", updatedAt: entry.fetchedAt, asOf: entry.asOf, missing, error: null })
    } else {
      bump()
    }
  } catch (e) {
    if (symbol === active.symbol && expiryId === active.expiryId) {
      // keep showing the last live chain if there is one; otherwise sample data
      const had = chains.has(k)
      setFeed({ state: had ? "stale" : "sample", error: e instanceof Error ? e.message : String(e) })
    }
  } finally {
    inflight.delete(k)
  }
}

/* ---------------- public API ---------------- */

/**
 * Live chain rows for one expiry, or null (then the caller uses sample rows).
 * Asks for the chain in the background when it is missing or old.
 */
export function liveChain(symbol: string, expiryId: string): ChainRow[] | null {
  const entry = chains.get(key(symbol, expiryId))
  const age = entry ? Date.now() - entry.fetchedAt : Infinity
  const isActive = symbol === active.symbol && expiryId === active.expiryId
  if (feedState.state !== "sample" && validExpiry(symbol, expiryId) && age > (isActive ? CHAIN_REFRESH_MS : OTHER_CHAIN_MAX_AGE_MS)) {
    queueMicrotask(() => void loadChain(symbol, expiryId))
  }
  return entry ? entry.rows : null
}

/** Expiries the backend lists for this index (null until loaded). */
export function liveExpiries(symbol: string): Expiry[] | null {
  return expiriesBySymbol.get(symbol) ?? null
}

/** The page's selected index / expiry: their chain refreshes every 20 s. */
export function setActive(symbol: string, expiryId: string) {
  if (symbol === active.symbol && expiryId === active.expiryId) return
  const symbolChanged = symbol !== active.symbol
  active = { symbol, expiryId }
  if (symbolChanged) {
    const list = expiriesBySymbol.get(symbol)
    if (list) {
      replaceInPlace(EXPIRIES, list)
      bump()
    } else if (started) {
      void loadExpiries(symbol).then(bump, () => undefined)
    }
  }
  if (started && expiryId) void loadChain(symbol, expiryId)
}

/** Start polling once (idempotent). Safe to call from every mount. */
export function startLive() {
  if (started) return
  started = true
  // never sit on "Connecting…" forever if the backend hangs
  setTimeout(() => {
    if (feedState.state === "loading") setFeed({ state: "sample", error: "no answer from the backend in 10 s" })
  }, 10_000)
  void (async () => {
    try {
      await loadUnderlyings()
      await Promise.all([loadSpots(), ...UNDERLYINGS.map((u) => loadExpiries(u.symbol))])
      markReady()
      bump()
    } catch (e) {
      markReady() // let queued chain requests run (they fail fast and keep sample data)
      setFeed({ state: "sample", error: e instanceof Error ? e.message : String(e) })
      return
    }
    const tick = () => {
      if (document.visibilityState === "hidden") return
      void loadSpots().catch(() => undefined)
    }
    setInterval(tick, SPOT_REFRESH_MS)
    setInterval(() => {
      if (document.visibilityState === "hidden" || !active.expiryId) return
      void loadChain(active.symbol, active.expiryId)
    }, CHAIN_REFRESH_MS)
    if (active.expiryId) void loadChain(active.symbol, active.expiryId)
  })()
}

/**
 * An Expiry for any id: the active index's list first, then any index's list, then
 * one built from the date itself (so a saved draft for another index or an old
 * expiry never crashes a lookup).
 */
export function expiryFor(id: string | undefined | null): Expiry {
  if (id) {
    const hit = EXPIRIES.find((e) => e.id === id)
    if (hit) return hit
    for (const list of expiriesBySymbol.values()) {
      const other = list.find((e) => e.id === id)
      if (other) return other
    }
    const built = toExpiries([id])[0]
    if (built) return built
  }
  return EXPIRIES[0]
}

/** The index for a symbol, or the first one (never undefined). */
export function underlyingFor(symbol: string | undefined | null): Underlying {
  return (symbol && UNDERLYINGS.find((x) => x.symbol === symbol)) || UNDERLYINGS[0]
}

/* ---------------- index candles (same source as the dashboard chart) ---------------- */

export interface LiveCandle {
  time: number // unix seconds, UTC (bar start)
  open: number
  high: number
  low: number
  close: number
}

const BAR_S = 300 // 5 minutes
const CANDLE_HISTORY = 1500 // ~20 sessions of 5m bars
const CANDLE_REFRESH_MS = 30_000 // re-read the last bars from the backend (they can be corrected)
const candleStore = new Map<string, { bars: LiveCandle[]; fetchedAt: number }>()
const candleInflight = new Set<string>()

function toCandles(rows: any[]): LiveCandle[] {
  const out: LiveCandle[] = []
  for (const r of rows ?? []) {
    const t = n(r?.time), o = n(r?.open), h = n(r?.high), l = n(r?.low), c = n(r?.close)
    if (t === null || !(o! > 0 && h! > 0 && l! > 0 && c! > 0)) continue
    // Session bars only (09:15-15:25 starts), like the engine's workspace reader: the
    // store also holds stray post-close rows (e.g. a 15:35 bar at the official close),
    // which are not 5m trading bars and drew a false last candle.
    if (!inSession(t)) continue
    out.push({ time: t, open: o!, high: h!, low: l!, close: c! })
  }
  return out
}

function mergeCandles(base: LiveCandle[], extra: LiveCandle[]): LiveCandle[] {
  const map = new Map<number, LiveCandle>()
  for (const b of base) map.set(b.time, b)
  for (const b of extra) map.set(b.time, b) // the backend's copy wins
  return [...map.values()].sort((a, b) => a.time - b.time)
}

async function loadCandles(symbol: string) {
  if (candleInflight.has(symbol)) return
  candleInflight.add(symbol)
  try {
    const have = candleStore.get(symbol)
    const limit = have ? 30 : CANDLE_HISTORY
    const data = await getJson(`/api/stock-data/intraday/paginated?ticker=${encodeURIComponent(symbol)}&interval=5m&limit=${limit}`)
    const rows = toCandles(data?.data)
    if (!rows.length) return
    candleStore.set(symbol, { bars: mergeCandles(have?.bars ?? [], rows), fetchedAt: Date.now() })
    applySpot(symbol)
    bump()
  } catch {
    /* keep what we have; the chart falls back to sample candles if it has nothing */
  } finally {
    candleInflight.delete(symbol)
  }
}

/** NSE session for an IST date: 09:15 to 15:30. */
function inSession(tSec: number): boolean {
  const ist = new Date((tSec + 19800) * 1000)
  const mins = ist.getUTCHours() * 60 + ist.getUTCMinutes()
  const wd = ist.getUTCDay()
  return wd !== 0 && wd !== 6 && mins >= 555 && mins < 930
}

/** Move the forming 5m candle with the live index price, like the dashboard does with its ticks. */
function applySpot(symbol: string) {
  const entry = candleStore.get(symbol)
  const u = underlying(symbol)
  if (!entry || !u || !(u.spot > 0) || !entry.bars.length) return
  const now = Math.floor(Date.now() / 1000)
  if (!inSession(now)) return
  const slot = now - (now % BAR_S)
  // a new array each time, so charts holding the old one re-render
  const bars = entry.bars
  const last = bars[bars.length - 1]
  if (last.time === slot) {
    if (last.close === u.spot) return
    entry.bars = [...bars.slice(0, -1), { ...last, high: Math.max(last.high, u.spot), low: Math.min(last.low, u.spot), close: u.spot }]
  } else if (slot > last.time) {
    entry.bars = [...bars, { time: slot, open: last.close, high: Math.max(last.close, u.spot), low: Math.min(last.close, u.spot), close: u.spot }]
  }
}

/** Live 5m candles for an index (null until loaded). Starts and keeps them fresh. */
export function liveCandles(symbol: string): LiveCandle[] | null {
  const entry = candleStore.get(symbol)
  if (!entry || Date.now() - entry.fetchedAt > CANDLE_REFRESH_MS) queueMicrotask(() => void loadCandles(symbol))
  return entry ? entry.bars : null
}
