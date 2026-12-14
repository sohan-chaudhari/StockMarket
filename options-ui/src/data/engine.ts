/* eslint-disable @typescript-eslint/no-explicit-any -- engine replies are untyped JSON; every field is checked with num()/String() before use */
/**
 * Live data from the LEVERAGE Options engine, read through our backend's
 * /api/engine/* proxy (needs the site login; without it everything stays null
 * and the pages keep their labelled sample data).
 *
 *   model call      GET /api/engine/signals            (X-Symbol header picks the index)
 *   past calls      GET /api/engine/signal_archive     (both indices, deduplicated per day)
 *   FII / DII       GET /api/engine/analytics/fii-dii
 *   IV rank, VIX    GET /api/engine/analytics/iv-rank/{symbol}, /api/engine/status
 *   intraday PCR    GET /api/engine/analytics/flow/{symbol}/history
 *
 * The engine only computes a call during market hours (09:15-15:30 IST); outside
 * them `latest` is empty and the model-call panel says so instead of inventing one.
 */
import { useSyncExternalStore } from "react"
import type { OptType } from "./mock"

/* ---------------- shapes the pages use ---------------- */

export type EngineCall = "BUY CALL" | "BUY PUT" | "WAIT"

export interface EngineSignal {
  id: string
  ts: number // epoch ms
  when: string // "14 Dec, 10:25"
  call: EngineCall
  /** what the engine itself said: BUY_CE, BUY_PE, THETA_CE, THETA_PE, NO_SIGNAL */
  raw: string
  type: OptType | null
  strike: number
  premium: number // option price when the call was made
  score: number
  adx: number
  regime: string
  reasons: string[] // engine's own "pros" (or reasoning lines)
  against: string[] // engine's "cons"
}

export interface EngineLatest extends EngineSignal {
  now: number // option price now
  stop: { premium: number; index: number | null; why: string } | null
  targets: { premium: number; index: number | null; why: string }[]
  status: string // e.g. NO_TRADE, ACTIVE
  ageSecs: number | null
}

export interface FlowDay {
  date: string
  fii: number
  dii: number
}

/** FII net in index/stock futures and options for one session, ₹ crore. */
export interface FiiDerivatives {
  date: string // "11 Dec"
  items: { label: string; value: number }[]
}

export interface PartyRow {
  name: string
  long: number // contracts
  short: number
  netChg: number // change in (long - short) vs the previous session
}

/** NSE participant-wise index options OI (calls and puts), latest session. */
export interface PartyPositions {
  date: string
  calls: PartyRow[]
  puts: PartyRow[]
}

export interface IvDay {
  date: string // "11 Dec"
  iv: number // ATM IV, %
  vix: number | null
}

export interface IvRank {
  rank: number
  percentile: number
  days: number
}

export interface PcrPoint {
  t: number // epoch ms
  pcr: number
  callOi: number | null
  putOi: number | null
}

interface PerSymbol {
  latest: EngineLatest | null
  latestAt: number
  ivRank: IvRank | null
  pcr: PcrPoint[] | null
  ivHistory?: IvDay[] | null
  futures?: FuturesPoint[] | null
}

/** Near-month futures OI + price, one reading per 15-minute slot (last in the slot). */
export interface FuturesPoint {
  day: string // "11 Dec"
  time: string // "14:15" IST, slot start
  oi: number
  price: number
}

/* ---------------- store ---------------- */

const SIGNAL_REFRESH_MS = 10_000 // the engine's cycle is 10 s
const SLOW_REFRESH_MS = 120_000 // archive, FII/DII, IV rank, PCR history
const SYMBOLS = ["NIFTY", "BANKNIFTY"]

let version = 0
let available: boolean | null = null // null = not asked yet; false = no login / engine down
let archive: EngineSignal[] | null = null
let flows: FlowDay[] | null = null
let fiiDerivs: FiiDerivatives | null = null
let positions: PartyPositions | null = null
let vix: number | null = null
const bySymbol = new Map<string, PerSymbol>()
const listeners = new Set<() => void>()
let started = false

function bump() {
  version++
  listeners.forEach((l) => l())
}

export function useEngineVersion(): number {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l)
      return () => listeners.delete(l)
    },
    () => version,
  )
}

/** True once the engine answered through the proxy (i.e. the user is logged in). */
export const engineAvailable = () => available === true

const slot = (symbol: string): PerSymbol => {
  let s = bySymbol.get(symbol)
  if (!s) bySymbol.set(symbol, (s = { latest: null, latestAt: 0, ivRank: null, pcr: null }))
  return s
}

async function engineGet(path: string, symbol?: string): Promise<any> {
  const res = await fetch(`/api/engine/${path}`, {
    credentials: "same-origin",
    headers: symbol ? { "X-Symbol": symbol } : undefined,
  })
  if (res.status === 401 || res.status === 403) {
    available = false
    throw new Error("not logged in")
  }
  if (!res.ok) throw new Error(`${res.status} ${path}`)
  available = true
  return res.json()
}

/* ---------------- mapping ---------------- */

const num = (v: unknown): number | null => {
  const x = typeof v === "string" ? parseFloat(v) : v
  return typeof x === "number" && Number.isFinite(x) ? x : null
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"]

/** Engine timestamps are IST wall-clock ("2026-12-11 15:26:57.5+05:30" or naive). */
export function istMs(s: string): number {
  const m = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?/.exec(s || "")
  if (!m) return NaN
  const [, y, mo, d, h, mi, se] = m.map(Number)
  return Date.UTC(y, mo - 1, d, h, mi, se || 0) - 5.5 * 3600_000
}

export function istLabel(ms: number): string {
  const t = new Date(ms + 5.5 * 3600_000)
  const hh = String(t.getUTCHours()).padStart(2, "0")
  const mm = String(t.getUTCMinutes()).padStart(2, "0")
  return `${t.getUTCDate()} ${MONTHS[t.getUTCMonth()]}, ${hh}:${mm}`
}

export function callOf(raw: string): { call: EngineCall; type: OptType | null } {
  if (raw === "BUY_CE") return { call: "BUY CALL", type: "CE" }
  if (raw === "BUY_PE") return { call: "BUY PUT", type: "PE" }
  return { call: "WAIT", type: null }
}

/** "25700.0 CE" -> [25700, "CE"] */
export function parseTarget(s: unknown): [number, OptType | null] {
  const m = /([\d.]+)\s*(CE|PE)?/i.exec(String(s ?? ""))
  if (!m) return [0, null]
  return [Math.round(parseFloat(m[1])), (m[2]?.toUpperCase() as OptType) ?? null]
}

/** Which index an archived target strike belongs to (strike ranges never overlap). */
export function symbolOfStrike(strike: number): string {
  return strike >= 40_000 ? "BANKNIFTY" : "NIFTY"
}

const thetaNote = (raw: string) =>
  raw.startsWith("THETA")
    ? [`The engine sees an option-selling (${raw === "THETA_CE" ? "sell call" : "sell put"}) setup. This page only places buy trades, so it shows Wait.`]
    : []

export function toLatest(sig: any, spot: number): EngineLatest | null {
  if (!sig || typeof sig !== "object" || !sig.signal) return null
  const raw = String(sig.signal)
  const { call, type } = callOf(raw)
  const top = sig.top_opportunity || {}
  const ts = sig.trade_structure || {}
  const [tStrike] = parseTarget(sig.target_strike)
  const strike = Math.round(num(top.strike) ?? tStrike ?? 0)
  const entry = num(ts.entry_price) ?? num(top.ltp) ?? 0
  const sl = num(ts.stop_loss_price) ?? num(sig.stop_loss?.premium_level)
  const when = istMs(String(sig.timestamp || ""))
  const targets = (Array.isArray(ts.targets) ? ts.targets : [])
    .map((t: any) => ({
      premium: num(t.premium_level ?? t.price) ?? 0,
      index: num(t.index_level),
      why: [t.tier, t.source, num(t.gain_pct) !== null ? `${num(t.gain_pct)!.toFixed(1)}%` : ""].filter(Boolean).join(" · "),
    }))
    .filter((t: { premium: number }) => t.premium > 0)
  const tradable = call !== "WAIT"
  return {
    id: String(sig.signal_id || sig.timestamp || raw),
    ts: when,
    when: Number.isFinite(when) ? istLabel(when) : "",
    call,
    raw,
    type: tradable ? type : null,
    strike,
    premium: entry,
    now: num(top.ltp) ?? entry,
    score: Math.round((num(sig.total_score) ?? 0) * 10) / 10,
    adx: Math.round((num(sig.hybrid_adx?.adx_15m) ?? num(sig.regime_details?.adx_value) ?? 0) * 10) / 10,
    regime: String(sig.regime_details?.regime || ""),
    reasons: [...thetaNote(raw), ...(Array.isArray(sig.pros) ? sig.pros.map(String) : [])],
    against: Array.isArray(sig.cons) ? sig.cons.map(String) : [],
    stop: tradable && sl ? { premium: sl, index: num(sig.stop_loss?.index_level) ?? (spot || null), why: String(sig.stop_loss?.source || "engine stop-loss") } : null,
    targets: tradable ? targets : [],
    status: String(sig.status || ""),
    ageSecs: num(sig.signal_age_secs),
  }
}

export function toArchive(rows: any[]): EngineSignal[] {
  if (!Array.isArray(rows)) return []
  return rows
    .map((r) => {
      const raw = String(r.signal_direction || "")
      const { call, type } = callOf(raw)
      const [strike, side] = parseTarget(r.target_strike)
      const ts = istMs(String(r.timestamp || ""))
      return {
        id: `arch-${r.id}`,
        ts,
        when: Number.isFinite(ts) ? istLabel(ts) : "",
        call,
        raw,
        type: call === "WAIT" ? null : (type ?? side),
        strike,
        premium: num(r.premium_price) ?? 0,
        score: Math.round((num(r.total_score) ?? 0) * 10) / 10,
        adx: Math.round((num(r.adx_value) ?? 0) * 10) / 10,
        regime: String(r.regime || ""),
        reasons: [...thetaNote(raw), ...String(r.reasoning || "").split("\n").filter(Boolean)],
        against: [],
      }
    })
    .filter((s) => s.strike > 0 && Number.isFinite(s.ts))
    .sort((a, b) => b.ts - a.ts)
}

/**
 * FII/DII rows -> one per real session. The engine re-fetches on non-trading days
 * and stores the previous session's figures again under that date; drop weekend
 * rows and any row identical to the session before it.
 */
export function toFlows(payload: any): FlowDay[] {
  const rows = (Array.isArray(payload?.history) ? payload.history : [])
    .map((r: any) => ({ date: String(r.trade_date || ""), fii: num(r.fii_net), dii: num(r.dii_net) }))
    .filter((r: any) => /^\d{4}-\d{2}-\d{2}$/.test(r.date) && r.fii !== null && r.dii !== null)
    .filter((r: any) => {
      const d = new Date(r.date + "T00:00:00Z").getUTCDay()
      return d !== 0 && d !== 6
    })
    .sort((a: any, b: any) => (a.date < b.date ? -1 : 1))
  const out: FlowDay[] = []
  const seen = new Set<string>()
  for (const r of rows) {
    if (seen.has(r.date)) continue
    const prev = out[out.length - 1]
    if (prev && prev.fii === r.fii && prev.dii === r.dii) continue
    seen.add(r.date)
    const [, m, d] = r.date.split("-").map(Number)
    out.push({ date: `${d} ${MONTHS[m - 1]}`, fii: r.fii, dii: r.dii })
  }
  return out
}

/** Weekday rows, oldest first, with sessions that only repeat the previous one removed. */
function sessions(payload: any): any[] {
  const rows = (Array.isArray(payload?.history) ? payload.history : [])
    .filter((r: any) => /^\d{4}-\d{2}-\d{2}$/.test(String(r?.trade_date || "")))
    .filter((r: any) => {
      const d = new Date(String(r.trade_date) + "T00:00:00Z").getUTCDay()
      return d !== 0 && d !== 6
    })
    .sort((a: any, b: any) => (a.trade_date < b.trade_date ? -1 : 1))
  const out: any[] = []
  for (const r of rows) {
    const prev = out[out.length - 1]
    if (prev && prev.trade_date === r.trade_date) continue
    if (prev && num(prev.fii_net) === num(r.fii_net) && num(prev.dii_net) === num(r.dii_net)) continue
    out.push(r)
  }
  return out
}

const dayLabel = (iso: string) => {
  const [, m, d] = iso.split("-").map(Number)
  return `${d} ${MONTHS[m - 1]}`
}

export function toFiiDerivatives(payload: any): FiiDerivatives | null {
  const rows = sessions(payload)
  for (let i = rows.length - 1; i >= 0; i--) {
    const r = rows[i]
    const items = [
      { label: "Index futures", value: num(r.fii_index_futures_cr) },
      { label: "Index options", value: num(r.fii_index_options_cr) },
      { label: "Stock futures", value: num(r.fii_stock_futures_cr) },
      { label: "Stock options", value: num(r.fii_stock_options_cr) },
    ]
    if (items.every((x) => x.value !== null)) return { date: dayLabel(r.trade_date), items: items as { label: string; value: number }[] }
  }
  return null
}

const PARTIES: [string, string][] = [["fii", "FII"], ["dii", "DII"], ["pro", "Pro"], ["client", "Retail"]]

export function toPositions(payload: any): PartyPositions | null {
  const rows = sessions(payload).filter((r) => r?.fii_options_oi && typeof r.fii_options_oi === "object")
  const cur = rows[rows.length - 1]
  if (!cur) return null
  const prev = rows[rows.length - 2]
  const side = (kind: "call" | "put"): PartyRow[] =>
    PARTIES.map(([key, name]) => {
      const p = cur.fii_options_oi[key] ?? {}
      const q = prev?.fii_options_oi?.[key] ?? null
      const long = num(p[`${kind}_long`]) ?? 0
      const short = num(p[`${kind}_short`]) ?? 0
      const before = q ? (num(q[`${kind}_long`]) ?? 0) - (num(q[`${kind}_short`]) ?? 0) : null
      return { name, long, short, netChg: before === null ? 0 : long - short - before }
    })
  return { date: dayLabel(cur.trade_date), calls: side("call"), puts: side("put") }
}

export function toIvHistory(payload: any): IvDay[] {
  return (Array.isArray(payload?.rows) ? payload.rows : [])
    .map((r: any) => ({ date: String(r.date || ""), iv: num(r.atm_iv), vix: num(r.vix) }))
    .filter((r: any) => /^\d{4}-\d{2}-\d{2}$/.test(r.date) && r.iv !== null && r.iv > 0)
    .map((r: any) => ({ date: dayLabel(r.date), iv: r.iv as number, vix: r.vix }))
}

export function toFutures(payload: any): FuturesPoint[] {
  const slots = new Map<number, FuturesPoint>()
  for (const r of Array.isArray(payload?.series) ? payload.series : []) {
    // The engine sends naive UTC ("2026-11-30T03:47:10" = 09:17 IST): mark it UTC.
    const raw = String(r?.time || "")
    const t = Date.parse(/[zZ]|[+-]\d\d:?\d\d$/.test(raw) ? raw : raw + "Z")
    const oi = num(r?.oi)
    const price = num(r?.price)
    if (!Number.isFinite(t) || !oi || !price || oi <= 0 || price <= 0) continue
    const ist = new Date(t + 5.5 * 3600_000)
    const mins = ist.getUTCHours() * 60 + ist.getUTCMinutes()
    if (mins < 555 || mins > 930 || ist.getUTCDay() === 0 || ist.getUTCDay() === 6) continue
    const slot = Math.floor(mins / 15) * 15
    const key = Math.floor(t / 86_400_000) * 10_000 + slot
    const day = `${ist.getUTCDate()} ${MONTHS[ist.getUTCMonth()]}`
    const time = `${String(Math.floor(slot / 60)).padStart(2, "0")}:${String(slot % 60).padStart(2, "0")}`
    slots.set(key, { day, time, oi, price }) // series is ascending: the last reading wins
  }
  return [...slots.entries()].sort((a, b) => a[0] - b[0]).map(([, p]) => p)
}

export function toPcr(payload: any): PcrPoint[] {
  const rows = Array.isArray(payload?.history) ? payload.history : []
  return rows
    .map((r: any) => ({ t: Date.parse(String(r.computed_at || r.timestamp || "")), pcr: num(r.pcr ?? r.pcr_oi ?? r.put_call_ratio), callOi: num(r.call_oi), putOi: num(r.put_oi) }))
    .filter((p: any) => Number.isFinite(p.t) && p.pcr !== null && p.pcr > 0)
    .map((p: any) => ({ t: p.t, pcr: p.pcr as number, callOi: p.callOi, putOi: p.putOi }))
    .sort((a: PcrPoint, b: PcrPoint) => a.t - b.t)
}

/* ---------------- loaders ---------------- */

let spotOf: (symbol: string) => number = () => 0

async function loadSignal(symbol: string) {
  const d = await engineGet("signals", symbol)
  const s = slot(symbol)
  s.latest = toLatest(d?.latest, spotOf(symbol))
  if (s.latest && s.latest.ageSecs === null) s.latest.ageSecs = num(d?.signal_age_secs)
  s.latestAt = Date.now()
}

async function loadSlow() {
  const jobs: Promise<unknown>[] = [
    engineGet("signal_archive").then((rows) => (archive = toArchive(rows))),
    engineGet("analytics/fii-dii").then((p) => {
      flows = toFlows(p)
      fiiDerivs = toFiiDerivatives(p)
      positions = toPositions(p)
    }),
    engineGet("status").then((st) => {
      const v = num(st?.vix ?? st?.india_vix ?? st?.data?.vix)
      vix = v && v > 0 ? v : vix
    }),
  ]
  for (const sym of SYMBOLS) {
    jobs.push(
      engineGet(`analytics/iv-rank/${sym}`).then((p) => {
        const rank = num(p?.iv_rank)
        slot(sym).ivRank = rank === null ? null : { rank: Math.round(rank), percentile: Math.round(num(p?.iv_percentile) ?? rank), days: num(p?.history_days) ?? 0 }
      }),
      engineGet(`analytics/flow/${sym}/history?limit=300`).then((p) => (slot(sym).pcr = toPcr(p))),
      engineGet(`analytics/iv-history/${sym}`).then((p) => (slot(sym).ivHistory = toIvHistory(p))),
      engineGet(`analytics/futures-oi/${sym}?hours=360`).then((p) => (slot(sym).futures = toFutures(p))),
    )
  }
  await Promise.allSettled(jobs)
}

/** Start polling the engine (idempotent). `spot` gives the live index level for stop-loss fallbacks. */
export function startEngine(spot: (symbol: string) => number) {
  spotOf = spot
  if (started) return
  started = true
  const fast = async () => {
    if (document.visibilityState === "hidden" || available === false) return
    await Promise.allSettled(SYMBOLS.map(loadSignal))
    bump()
  }
  const slow = async () => {
    if (document.visibilityState === "hidden" || available === false) return
    await loadSlow()
    bump()
  }
  void fast().then(slow)
  setInterval(fast, SIGNAL_REFRESH_MS)
  setInterval(slow, SLOW_REFRESH_MS)
}

/* ---------------- reads ---------------- */

export const engineLatest = (symbol: string) => bySymbol.get(symbol)?.latest ?? null
export const engineIvRank = (symbol: string) => bySymbol.get(symbol)?.ivRank ?? null
export const enginePcr = (symbol: string) => bySymbol.get(symbol)?.pcr ?? null
export const engineVix = () => vix
export const engineFlows = () => flows
export const engineFiiDerivatives = () => fiiDerivs
export const enginePositions = () => positions
/** Daily ATM IV (broken readings removed by the engine), oldest first; null until loaded. */
/** Futures OI + price in 15-minute slots (null until loaded; [] = engine has none). */
export const engineFutures = (symbol: string) => bySymbol.get(symbol)?.futures ?? null
export const engineIvHistory = (symbol: string) => bySymbol.get(symbol)?.ivHistory ?? null
export function engineArchive(symbol: string): EngineSignal[] | null {
  return archive ? archive.filter((s) => symbolOfStrike(s.strike) === symbol) : null
}


/* ---------------- intraday history (latest session) ---------------- */

const istDay = (ms: number) => new Date(ms + 5.5 * 3600_000).toISOString().slice(0, 10)
const weekday = (iso: string) => {
  const d = new Date(iso + "T00:00:00Z").getUTCDay()
  return d !== 0 && d !== 6
}

/** The session a series is shown for: today if it has readings, else the latest weekday that does. */
export interface SessionPick<T> {
  day: string // YYYY-MM-DD (IST)
  label: string // "11 Dec"
  today: boolean
  points: T[]
}

function latestSession<T>(points: T[], at: (p: T) => number, min = 2): SessionPick<T> | null {
  const byDay = new Map<string, T[]>()
  for (const p of points) {
    const d = istDay(at(p))
    if (!weekday(d)) continue
    const list = byDay.get(d) ?? []
    list.push(p)
    byDay.set(d, list)
  }
  const days = [...byDay.keys()].filter((d) => (byDay.get(d)?.length ?? 0) >= min).sort()
  const day = days[days.length - 1]
  if (!day) return null
  const [, m, dd] = day.split("-").map(Number)
  return { day, label: `${dd} ${MONTHS[m - 1]}`, today: day === istDay(Date.now()), points: byDay.get(day)! }
}

/** PCR (and call/put OI) readings of the latest session, oldest first; null if none. */
export function enginePcrSession(symbol: string): SessionPick<PcrPoint> | null {
  return latestSession(enginePcr(symbol) ?? [], (p) => p.t)
}

export interface ComboPoint {
  t: number // epoch ms
  v: number // CE + PE premium
}

const comboStore = new Map<string, { fetchedAt: number; series: Record<string, ComboPoint[]>; label: string; today: boolean }>()
const comboInflight = new Set<string>()
const COMBO_REFRESH_MS = 60_000

/**
 * Today's combined premium for straddle/strangle combos (ce:pe strikes), keyed like the
 * engine: "25900" for a straddle, "26100/25700" for a strangle. Null until loaded.
 * The engine records the nearest expiry only.
 */
export function engineCombos(symbol: string, combos: [number, number][]): { series: Record<string, ComboPoint[]>; label: string; today: boolean } | null {
  if (available === false || !combos.length) return null
  const key = `${symbol}|${combos.map(([c, p]) => `${c}:${p}`).join(",")}`
  const entry = comboStore.get(key)
  if ((!entry || Date.now() - entry.fetchedAt > COMBO_REFRESH_MS) && !comboInflight.has(key)) {
    comboInflight.add(key)
    const q = combos.map(([c, p]) => `${c}:${p}`).join(",")
    // 5 days back, so after hours / on a Monday morning the last session still shows.
    engineGet(`analytics/multi-straddle/${symbol}?combos=${encodeURIComponent(q)}&hours=120`)
      .then((d) => {
        const all: Record<string, ComboPoint[]> = {}
        for (const [label, rows] of Object.entries(d?.series ?? {})) {
          all[label] = (Array.isArray(rows) ? rows : [])
            .map((r: any) => ({ t: istMs(String(r.time || "")), v: num(r.premium) ?? 0 }))
            .filter((p) => Number.isFinite(p.t) && p.v > 0)
            .sort((a, b) => a.t - b.t)
        }
        // The session is chosen from the first combo (the straddle); every combo is cut to it.
        const pick = latestSession(all[Object.keys(all)[0]] ?? [], (p) => p.t)
        const series: Record<string, ComboPoint[]> = {}
        for (const [label, pts] of Object.entries(all)) series[label] = pick ? pts.filter((p) => istDay(p.t) === pick.day) : []
        comboStore.set(key, { fetchedAt: Date.now(), series, label: pick?.label ?? "", today: !!pick?.today })
        bump()
      })
      .catch(() => comboStore.set(key, { fetchedAt: Date.now(), series: {}, label: "", today: false }))
      .finally(() => comboInflight.delete(key))
  }
  return entry ? { series: entry.series, label: entry.label, today: entry.today } : null
}
