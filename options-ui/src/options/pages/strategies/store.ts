/**
 * Saved drafts and the name of the strategy being built. Module-level so they survive tab
 * switches and the page remounting on an index change; drafts also go to localStorage.
 */
import { useSyncExternalStore } from "react"
import { EXPIRIES, UNDERLYINGS } from "@/data/mock"
import { liveExpiries } from "@/data/live"
import { useOptions } from "@/options/context"
import { legsFromTemplate, newLegId, type BuilderLeg } from "./math"
import { TEMPLATES } from "./templates"

export interface Draft {
  id: string
  name: string
  symbol: string
  expiryId: string
  legs: BuilderLeg[]
  savedOn: string
}

const KEY = "lv-options-drafts-v1"

function sample(id: string, name: string, symbol: string, expiry: number, tpl: string, savedOn: string): Draft | null {
  const u = UNDERLYINGS.find((x) => x.symbol === symbol)
  const list = liveExpiries(symbol) ?? EXPIRIES
  const exp = list[Math.min(expiry, list.length - 1)]
  if (!u || !exp) return null // e.g. FINNIFTY once the live index list is in
  return { id, name, symbol, expiryId: exp.id, savedOn, legs: legsFromTemplate(TEMPLATES.find((x) => x.id === tpl)!, u, exp) }
}

const seeds = () => [
  sample("d1", "Weekly iron condor", "NIFTY", 0, "iron-condor", "9 Dec 2026"),
  sample("d2", "Bank breakout straddle", "BANKNIFTY", 2, "long-straddle", "8 Dec 2026"),
  sample("d3", "FinNifty floor trade", "FINNIFTY", 1, "bull-put-spread", "4 Dec 2026"),
].filter((d): d is Draft => d !== null)

const isDraft = (d: Draft) =>
  typeof d?.id === "string" &&
  typeof d.name === "string" &&
  UNDERLYINGS.some((u) => u.symbol === d.symbol) &&
  /^\d{4}-\d{2}-\d{2}$/.test(d.expiryId ?? "") && // any index's expiry, not just the active list
  Array.isArray(d.legs) &&
  d.legs.every((l) => Number.isFinite(l?.strike) && Number.isFinite(l.price) && Number.isFinite(l.lots))

function load(): Draft[] {
  try {
    const raw = localStorage.getItem(KEY)
    if (raw) {
      const parsed: unknown = JSON.parse(raw)
      if (Array.isArray(parsed)) return (parsed as Draft[]).filter(isDraft)
    }
  } catch {
    /* storage blocked or corrupt: fall back to the samples */
  }
  return seeds()
}

let drafts: Draft[] | null = null
let builderName = ""
const listeners = new Set<() => void>()

const emit = () => listeners.forEach((f) => f())
const subscribe = (f: () => void) => {
  listeners.add(f)
  return () => void listeners.delete(f)
}
const getDrafts = () => (drafts ??= load())

function commit(next: Draft[]) {
  drafts = next
  try {
    localStorage.setItem(KEY, JSON.stringify(next))
  } catch {
    /* keep them in memory only */
  }
  emit()
}

const nextId = () => `d${Math.max(0, ...getDrafts().map((d) => Number(d.id.slice(1)) || 0)) + 1}`

export const useDrafts = () => useSyncExternalStore(subscribe, getDrafts)

export const useBuilderName = () => useSyncExternalStore(subscribe, () => builderName)

export function setBuilderName(name: string) {
  builderName = name
  emit()
}

/** Saving under an existing name (same index) updates that draft. */
export function saveDraft(d: Omit<Draft, "id" | "savedOn">) {
  const all = getDrafts()
  const same = all.find((x) => x.symbol === d.symbol && x.name === d.name)
  const saved: Draft = { ...d, legs: d.legs.map((l) => ({ ...l })), id: same?.id ?? nextId(), savedOn: "10 Dec 2026" }
  commit([saved, ...all.filter((x) => x.id !== saved.id)])
}

export const renameDraft = (id: string, name: string) => commit(getDrafts().map((d) => (d.id === id ? { ...d, name } : d)))

export const deleteDraft = (id: string) => commit(getDrafts().filter((d) => d.id !== id))

export function duplicateDraft(id: string) {
  const all = getDrafts()
  const i = all.findIndex((d) => d.id === id)
  if (i < 0) return
  const copy: Draft = { ...all[i], id: nextId(), name: `${all[i].name} (copy)`, legs: all[i].legs.map((l) => ({ ...l })) }
  commit([...all.slice(0, i + 1), copy, ...all.slice(i + 1)])
}

/** Puts a set of legs into the builder (switching index / expiry if needed) and opens it. */
export function useLoadIntoBuilder() {
  const { u, setSymbol, expiry, setExpiryId, setLegs, go } = useOptions()
  return (s: { name: string; legs: BuilderLeg[]; symbol?: string; expiryId?: string }) => {
    // Both setters clear the legs, so they have to run before setLegs.
    if (s.symbol && s.symbol !== u.symbol) setSymbol(s.symbol)
    if (s.expiryId && s.expiryId !== expiry.id) setExpiryId(s.expiryId)
    setLegs(s.legs.map((l) => ({ ...l, id: newLegId() })))
    setBuilderName(s.name)
    go("strategies", "build")
  }
}
