/** Builds every candidate trade the Strategy Finder lists. */
import type { Expiry, Underlying } from "@/data/mock"
import { analyze, expiryOf, legsFromTemplate, pnlAt, quote, type Analysis, type BuilderLeg } from "./math"
import { TEMPLATES, type Template, type ViewKey } from "./templates"

export interface Candidate {
  id: string
  templateId: string
  name: string
  description: string
  view: ViewKey
  expiry: Expiry
  legs: BuilderLeg[]
  a: Analysis
  /** Strikes mirror each other (equal-width wings). */
  symmetric: boolean
  /** > 0 for net option buyers, which suits cheap implied volatility. */
  ivFit: number
}

/** Calendar spreads span two expiries, so they live in the builder only. */
// Box spreads read as "certain profit" and bury real trades; covered calls and protective puts need index units.
const NOT_SEARCHED = ["box-spread", "covered-call", "protective-put"]
export const FINDER_TEMPLATES = TEMPLATES.filter((t) => !NOT_SEARCHED.includes(t.id) && !t.legs.some((l) => l.next))

/** The template as written, moved one strike each way, with wider wings, and lopsided. */
function variants(t: Template): Template[] {
  const offsets = t.legs.map((l) => l.offset)
  const centre = (Math.min(...offsets) + Math.max(...offsets)) / 2
  const remap = (f: (offset: number) => number): Template => ({ ...t, legs: t.legs.map((l) => ({ ...l, offset: Math.round(f(l.offset)) })) })
  const out = [t, remap((o) => o - 1), remap((o) => o + 1), remap((o) => centre + (o - centre) * 1.5)]
  if (new Set(offsets).size > 2) out.push(remap((o) => (o === Math.max(...offsets) ? o + 2 : o)))
  return out
}

export function buildCandidates(u: Underlying, expiries: Expiry[]): Candidate[] {
  const seen = new Set<string>()
  const out: Candidate[] = []
  for (const expiry of expiries) {
    for (const t of FINDER_TEMPLATES) {
      for (const v of variants(t)) {
        const legs = legsFromTemplate(v, u, expiry)
        const id = `${expiry.id}|${t.id}|${legs.map((l) => `${l.side}${l.type}${l.strike}x${l.lots}`).join(",")}`
        if (seen.has(id)) continue
        seen.add(id)
        const strikes = [...new Set(legs.map((l) => l.strike))].sort((a, b) => a - b)
        const ends = strikes[0] + strikes[strikes.length - 1]
        out.push({
          id,
          templateId: t.id,
          name: t.name,
          description: t.description,
          view: t.view,
          expiry,
          legs: legs.map((l) => ({ ...l, price: quote(u, expiryOf(l, expiry), l.strike, l.type) })),
          a: analyze(legs, u, expiry),
          symmetric: strikes.every((s, i) => s + strikes[strikes.length - 1 - i] === ends),
          ivFit: t.legs.reduce((a, l) => a + (l.side === "BUY" ? l.lots : -l.lots), 0),
        })
      }
    }
  }
  return out
}

export interface RangeResult {
  worst: number
  best: number
  avg: number
}

/** Result at expiry across the levels you expect. */
export function inRange(c: Candidate, from: number, to: number, u: Underlying): RangeResult {
  const ys = Array.from({ length: 11 }, (_, i) => pnlAt(c.legs, from + ((to - from) * i) / 10, c.a.horizon, 0, u, c.expiry))
  return { worst: Math.min(...ys), best: Math.max(...ys), avg: ys.reduce((a, b) => a + b, 0) / ys.length }
}
