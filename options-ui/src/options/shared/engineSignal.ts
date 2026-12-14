/**
 * The Options engine's calls (src/data/engine.ts) in the page's Signal shape, so
 * the model-call panel, "Why this call" and the past-calls table show real calls.
 *
 * Not invented here: entry, stop, targets, score, ADX and the reasons all come
 * from the engine. Two things the engine does not give are left honest:
 *  - past calls carry no result (the engine archive has no exit), so they read
 *    "Result not tracked" instead of a made-up win/loss;
 *  - the engine's reasons are text lines, shown as pillars that count 1 each.
 */
import { engineArchive, engineAvailable, engineLatest, type EngineSignal } from "@/data/engine"
import type { Underlying } from "@/data/mock"
import type { Pillar, Signal } from "../pages/today/data"

const BAR0 = 9 * 60 + 15

function barOf(ts: number): number {
  const t = new Date(ts + 5.5 * 3600_000)
  return Math.max(0, Math.floor((t.getUTCHours() * 60 + t.getUTCMinutes() - BAR0) / 5))
}

function pillarsOf(reasons: string[], against: string[]): Pillar[] {
  const label = (s: string) => {
    const head = s.split(/[:(—-]/)[0].trim()
    return head.length > 2 && head.length <= 32 ? head : s.slice(0, 28)
  }
  return [
    ...reasons.map((r) => ({ label: label(r), score: 1, max: 1, why: r })),
    ...against.map((r) => ({ label: label(r), score: 0, max: 1, why: `Against: ${r}` })),
  ]
}

function base(s: EngineSignal, u: Underlying, expiryLabel: string, spotAt: number): Omit<Signal, "entry" | "now" | "stop" | "targets"> {
  return {
    id: s.id,
    ts: s.ts,
    day: 0,
    bar: barOf(s.ts),
    when: s.when,
    call: s.call,
    type: s.type,
    strike: s.strike || Math.round(spotAt / u.step) * u.step,
    expiryLabel,
    spotAt,
    entries: [],
    targetsHit: 0,
    outcome: s.call === "WAIT" ? "skipped" : "open",
    pnlPct: null,
    score: s.score,
    adx: s.adx,
    pillars: pillarsOf(s.reasons, s.against),
  }
}

/** The engine's current call, a "waiting for the market" WAIT, or null (engine not reachable). */
export function engineCall(u: Underlying, expiryLabel: string): Signal | null {
  if (!engineAvailable()) return null
  const s = engineLatest(u.symbol)
  if (!s) {
    const now = Date.now()
    return {
      ...base(
        { id: "engine-idle", ts: now, when: "", call: "WAIT", raw: "NO_SIGNAL", type: null, strike: 0, premium: 0, score: 0, adx: 0, regime: "", reasons: ["The model makes calls only while the market is open (09:15–15:30 IST, weekdays)."], against: [] },
        u,
        expiryLabel,
        u.spot,
      ),
      when: "market closed",
      entry: 0,
      now: 0,
      stop: null,
      targets: [],
    }
  }
  const sig = base(s, u, expiryLabel, u.spot)
  if (s.call === "WAIT" || !s.type) return { ...sig, call: "WAIT", type: null, entry: 0, now: 0, stop: null, targets: [], outcome: "skipped" }
  return {
    ...sig,
    entry: s.premium,
    now: s.now,
    stop: s.stop ? { premium: s.stop.premium, index: s.stop.index ?? u.spot, why: s.stop.why } : null,
    targets: s.targets.map((t) => ({ premium: t.premium, index: t.index ?? u.spot, why: t.why })),
  }
}

/** Past calls for this index from the engine archive, newest first (null = not reachable). */
export function engineHistory(u: Underlying, expiryLabel: string): Signal[] | null {
  const rows = engineArchive(u.symbol)
  if (!rows) return null
  return rows.map((s) => ({
    ...base(s, u, expiryLabel, 0),
    spotAt: 0,
    entry: s.call === "WAIT" ? 0 : s.premium,
    now: s.call === "WAIT" ? 0 : s.premium,
    stop: null,
    targets: [],
    outcome: s.call === "WAIT" ? "skipped" : "logged",
  }))
}
