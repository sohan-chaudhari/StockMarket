import { useEffect, useRef } from "react"
import { ChevronDown, Search, X } from "lucide-react"
import { FilterMulti, FilterSelect } from "@/components/tv/controls"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { Switch } from "@/components/ui/switch"
import { EXPIRIES } from "@/data/mock"
import { expiryFor } from "@/data/live"
import { int } from "@/lib/format"
import { cn } from "@/lib/utils"
import { useOptions } from "@/options/context"
import { FINDER_TEMPLATES } from "./finder"
import { atmOf, shortExpiry } from "./math"
import { VIEW_KEYS, type ViewKey } from "./templates"

export type MaxLoss = "any" | "capped" | "5000" | "10000" | "25000" | "50000"

export interface Filters {
  view: ViewKey | "Any"
  /** Expected closing levels, as typed. */
  from: string
  to: string
  expiries: string[]
  /** Strategy types the user unticked. */
  excluded: string[]
  maxLoss: MaxLoss
  symmetric: boolean
}

const LOSS_OPTIONS: { value: MaxLoss; label: string }[] = [
  { value: "any", label: "Any" },
  { value: "capped", label: "Capped only" },
  { value: "5000", label: "Up to ₹5,000" },
  { value: "10000", label: "Up to ₹10,000" },
  { value: "25000", label: "Up to ₹25,000" },
  { value: "50000", label: "Up to ₹50,000" },
]

/** Compact height/size shared by the toolbar's outlined selects. */
const SELECT_CLS = "h-6 px-2 text-[11px]"

/** The levels the filters mean, or null when no usable range is typed. */
export function rangeOf(f: Filters): [number, number] | null {
  const values = [f.from, f.to].map(Number).filter((n) => Number.isFinite(n) && n > 0)
  return values.length ? [Math.min(...values), Math.max(...values)] : null
}

function RangeFilter({ f, set }: { f: Filters; set: (p: Partial<Filters>) => void }) {
  const { u } = useOptions()
  const range = rangeOf(f)
  const preset = (from: number, to: number) => {
    const level = (pct: number) => String(Math.round((u.spot * (1 + pct / 100)) / u.step) * u.step)
    set({ from: level(from), to: level(to) })
  }
  const label = !range ? "Any" : range[0] === range[1] ? int(range[0]) : `${int(range[0])}–${int(range[1])}`
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button
          type="button"
          variant="outline"
          size="xs"
          className={`!bg-transparent gap-1 text-[11px] ${SELECT_CLS}`}
          aria-label="Expected price range"
          title="Where you expect the index to close. Trades are kept only if they make money on average across this range."
        >
          <span className="text-secondary-text">I expect</span>
          <span className="ui-mono">{label}</span>
          <ChevronDown className="size-3 text-secondary-text" />
        </Button>
      </PopoverTrigger>
      <PopoverContent align="start" className="z-[100] w-72 gap-3">
        <p className="t-micro">
          Where do you think {u.symbol} will close? Today: <span className="ui-mono text-foreground">{int(atmOf(u))}</span>. One box is enough for a target price.
        </p>
        <div className="flex gap-2">
          {(["from", "to"] as const).map((k) => (
            <label key={k} className="t-micro flex min-w-0 flex-1 flex-col gap-1">
              {k === "from" ? "From" : "To"}
              <Input inputMode="numeric" value={f[k]} onChange={(e) => set({ [k]: e.target.value.replace(/[^\d.]/g, "") })} placeholder={String(atmOf(u))} className="ui-mono text-foreground" />
            </label>
          ))}
        </div>
        <div className="flex flex-wrap gap-1">
          <Button variant="outline" size="sm" onClick={() => preset(1, 3)}>
            Up 1–3%
          </Button>
          <Button variant="outline" size="sm" onClick={() => preset(-1, 1)}>
            Flat ±1%
          </Button>
          <Button variant="outline" size="sm" onClick={() => preset(-3, -1)}>
            Down 1–3%
          </Button>
          <Button variant="ghost" size="sm" onClick={() => set({ from: "", to: "" })}>
            Clear
          </Button>
        </div>
      </PopoverContent>
    </Popover>
  )
}

/** Free-text search over strategy name, description, view and leg text. `/` (outside a field) focuses it. */
function SearchBox({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const ref = useRef<HTMLInputElement>(null)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "/" || e.metaKey || e.ctrlKey || e.altKey) return
      const t = e.target as HTMLElement | null
      if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return
      e.preventDefault()
      ref.current?.focus()
      ref.current?.select()
    }
    window.addEventListener("keydown", onKey)
    return () => window.removeEventListener("keydown", onKey)
  }, [])
  return (
    <div className="relative shrink-0">
      <Search aria-hidden className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-secondary-text" />
      <input
        ref={ref}
        type="text"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder="Search strategy, strike or type…"
        aria-label="Search strategies"
        className="h-7 w-56 rounded-full bg-[var(--bg-elevated)] pr-7 pl-7 text-[11px] text-foreground outline-none placeholder:text-secondary-text focus:ring-1 focus:ring-foreground/30"
      />
      {value ? (
        <button
          type="button"
          aria-label="Clear search"
          onClick={() => {
            onChange("")
            ref.current?.focus()
          }}
          className="absolute top-1/2 right-2 -translate-y-1/2 text-secondary-text hover:text-foreground"
        >
          <X className="size-3.5" />
        </button>
      ) : (
        <kbd aria-hidden className="pointer-events-none absolute top-1/2 right-2 -translate-y-1/2 rounded-[3px] border border-border px-1 text-[10px] leading-4 text-secondary-text">
          /
        </kbd>
      )}
    </div>
  )
}

/** Market-view filter as pills; the active pill is white with black text. */
function ViewPills({ value, onChange }: { value: Filters["view"]; onChange: (v: Filters["view"]) => void }) {
  return (
    <div role="radiogroup" aria-label="Your view" className="flex shrink-0 items-center gap-0.5">
      {(["Any" as const, ...VIEW_KEYS]).map((v) => {
        const on = value === v
        return (
          <button
            key={v}
            type="button"
            role="radio"
            aria-checked={on}
            title={v === "Any" ? "Show trades for every market view" : `Show trades that fit a ${v.toLowerCase()} view`}
            onClick={() => onChange(v)}
            className={cn(
              "h-6 rounded-full px-2.5 text-[11px] leading-none transition-colors",
              on ? "bg-white font-medium text-black" : "text-secondary-text hover:bg-[var(--row-hover)] hover:text-foreground",
            )}
          >
            {v}
          </button>
        )
      })}
    </div>
  )
}

export function FinderFilters({
  f,
  set,
  onReset,
  query = "",
  onQuery = () => {},
}: {
  f: Filters
  set: (p: Partial<Filters>) => void
  onReset: () => void
  query?: string
  onQuery?: (q: string) => void
}) {
  const types = FINDER_TEMPLATES.filter((t) => f.view === "Any" || t.view === f.view)
  const ticked = types.map((t) => t.id).filter((id) => !f.excluded.includes(id))
  return (
    <div className="flex shrink-0 flex-wrap items-center gap-1.5 py-1">
      <SearchBox value={query} onChange={onQuery} />
      <ViewPills value={f.view} onChange={(view) => set({ view, excluded: [] })} />
      <RangeFilter f={f} set={set} />
      <FilterMulti
        compact
        label="Expiry"
        values={f.expiries}
        onChange={(expiries) => set({ expiries })}
        options={EXPIRIES.map((e) => ({ value: e.id, label: shortExpiry(e), hint: `${e.days} days` }))}
        summary={f.expiries.length === 1 ? `Expiry ${shortExpiry(expiryFor(f.expiries[0]))}` : `${f.expiries.length} expiries`}
      />
      <FilterMulti
        compact
        label="Strategy types"
        values={ticked}
        onChange={(v) => set({ excluded: types.map((t) => t.id).filter((id) => !v.includes(id)) })}
        options={types.map((t) => ({ value: t.id, label: t.name }))}
        summary={ticked.length === types.length ? "All strategies" : `${ticked.length} of ${types.length} strategies`}
      />
      <FilterSelect label="Max loss" prefix="Max loss" className={SELECT_CLS} value={f.maxLoss} onChange={(maxLoss) => set({ maxLoss })} options={LOSS_OPTIONS} />
      <label
        className="flex cursor-pointer items-center gap-1 px-1 text-[11px] text-secondary-text"
        title="Only show trades whose strikes mirror each other around the middle"
      >
        <Switch size="sm" checked={f.symmetric} onCheckedChange={(symmetric) => set({ symmetric })} />
        Symmetric
      </label>
      <Button variant="ghost" size="xs" className="text-[11px] text-secondary-text" onClick={onReset}>
        Reset
      </Button>
    </div>
  )
}
