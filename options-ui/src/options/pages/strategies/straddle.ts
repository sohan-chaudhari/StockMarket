/** Synthetic history of call + put combined prices. Deterministic, ends exactly on today's chain prices. */
import { blackScholes, intradaySeries, smileIv, type ChainRow, type Expiry, type OptType, type Underlying } from "@/data/mock"
import { quote } from "./math"

export type Window = "0" | "1" | "3" | "7" | "30"

export const WINDOWS: { value: Window; label: string }[] = [
  { value: "0", label: "Today" },
  { value: "1", label: "1D" },
  { value: "3", label: "3D" },
  { value: "7", label: "7D" },
  { value: "30", label: "30D" },
]

export interface Combo {
  ce: number
  pe: number
}

export const comboKey = (c: Combo) => `${c.ce}:${c.pe}`
export const parseCombo = (s: string): Combo => {
  const [ce, pe] = s.split(":").map(Number)
  return { ce, pe }
}
export const comboLabel = (c: Combo) => (c.ce === c.pe ? `${c.ce}` : `${c.ce} CE + ${c.pe} PE`)

/** Stable 0..1 noise from two integers. */
const noise = (a: number, b: number) => {
  const x = Math.sin(a * 127.1 + b * 311.7) * 43758.5453
  return x - Math.floor(x)
}

export interface Tick {
  label: string
  spot: number
  /** Calendar days before today. */
  ago: number
  /** 0 = market open, 1 = close. */
  frac: number
}

const TODAY = Date.UTC(2026, 11, 10)
const SESSION_STEPS = 75 // 5-minute bars, 09:15 to 15:30

const clock = (frac: number) => {
  const m = 555 + Math.round(frac * (SESSION_STEPS - 1)) * 5
  return `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`
}

/** Index path over the last `window` calendar days (weekends skipped). */
export function spotPath(u: Underlying, window: Window): Tick[] {
  const span = Number(window)
  // Coarser bars for longer windows keep the lines readable.
  const every = span === 0 ? 1 : span <= 3 ? 3 : 12
  const picks = Array.from({ length: SESSION_STEPS }, (_, i) => i).filter((i) => i % every === 0 || i === SESSION_STEPS - 1)
  const today = intradaySeries(u)
  const seed = Math.round(u.spot)

  const days: { ago: number; open: number; close: number }[] = []
  let close = u.prevClose
  for (let ago = 1; ago <= span; ago++) {
    const weekday = new Date(TODAY - ago * 86_400_000).getUTCDay()
    if (weekday === 0 || weekday === 6) continue
    const open = close * (1 - (noise(seed, ago) - 0.47) * 0.011)
    days.unshift({ ago, open, close })
    close = open
  }

  const out: Tick[] = []
  for (const d of [...days, { ago: 0, open: 0, close: 0 }]) {
    const date = new Date(TODAY - d.ago * 86_400_000).toLocaleDateString("en-GB", { day: "2-digit", month: "short", timeZone: "UTC" })
    for (const i of picks) {
      const frac = i / (SESSION_STEPS - 1)
      // Past days: a straight walk from open to close with noise that vanishes at both ends.
      const spot = d.ago === 0 ? today[i].value : d.open + (d.close - d.open) * frac + (noise(seed + d.ago, i) - 0.5) * u.spot * 0.003 * Math.sin(Math.PI * frac)
      out.push({ label: span === 0 ? clock(frac) : `${date} ${clock(frac)}`, spot, ago: d.ago, frac })
    }
  }
  return out
}

function legPrice(u: Underlying, exp: Expiry, strike: number, type: OptType, t: Tick, last: boolean) {
  if (last) return quote(u, exp, strike, type)
  const T = (exp.days + t.ago + (1 - t.frac) * 0.27) / 365
  // IV drifts day to day and is a touch higher at the open; both fade to nothing at today's close.
  const drift = 1 + 0.05 * Math.sin(t.ago * 0.7) * Math.min(1, t.ago) + 0.035 * (1 - t.frac) + (noise(strike, Math.round(t.frac * 74) + t.ago * 101) - 0.5) * 0.012
  return blackScholes(type, t.spot, strike, T, smileIv(u, strike) * drift).price
}

export const premiumSeries = (u: Underlying, exp: Expiry, c: Combo, path: Tick[]) =>
  path.map((t, i) => {
    const last = i === path.length - 1
    return Math.round((legPrice(u, exp, c.ce, "CE", t, last) + legPrice(u, exp, c.pe, "PE", t, last)) * 100) / 100
  })

/** Open interest building up towards today's figure in the chain. */
export function oiSeries(chain: ChainRow[], strike: number, type: OptType, path: Tick[]) {
  const row = chain.find((r) => r.strike === strike)
  if (!row) return path.map(() => null)
  const leg = type === "CE" ? row.ce : row.pe
  return path.map((t) => {
    const dayStart = (leg.oi - leg.oiChg) * (1 - 0.014 * t.ago)
    const wobble = (noise(strike + (type === "CE" ? 1 : 2), Math.round(t.frac * 74) + t.ago * 101) - 0.5) * 0.015 * (1 - (t.ago === 0 ? t.frac : 0))
    return Math.round((dayStart + leg.oiChg * (t.ago === 0 ? t.frac : t.frac * 0.5)) * (1 + wobble))
  })
}

export const runningMean = (values: number[]) => {
  let sum = 0
  return values.map((v, i) => Math.round(((sum += v) / (i + 1)) * 100) / 100)
}
