import { useMemo, useState } from "react"
import { flexRender, getCoreRowModel, getSortedRowModel, useReactTable, type ColumnDef, type SortingState } from "@tanstack/react-table"
import { ArrowDown, ArrowUp } from "lucide-react"
import { toast } from "sonner"
import { EXPIRIES } from "@/data/mock"
import { int, inr, num, signedInr, toneClass } from "@/lib/format"
import { cn } from "@/lib/utils"
import { useOptions } from "@/options/context"
import { Term } from "@/options/Term"
import { FinderFilters, rangeOf, type Filters } from "./FinderFilters"
import { buildCandidates, inRange, type Candidate, type RangeResult } from "./finder"
import { shortExpiry } from "./math"
import { LegChips } from "./LegChips"
import { useLoadIntoBuilder } from "./store"

type Row = Candidate & { range: RangeResult | null }

const money = (v: number | null) => (v === null ? "Unlimited" : inr(v, 0))

/** Lower-case text the search box matches against: name, description, view and each leg (strike, CE/PE, call/put, buy/sell). */
const haystack = (r: Row) =>
  [
    r.name,
    r.description,
    r.view,
    ...r.legs.map((l) => `${l.side === "BUY" ? "buy" : "sell"} ${l.strike} ${l.type} ${l.type === "CE" ? "call" : "put"}`),
  ]
    .join(" ")
    .toLowerCase()

/** Low-value columns drop out when the panel is narrow (container query on the root). */
const WIDE_ONLY = "hidden @[900px]/finder:table-cell"

const BASE: ColumnDef<Row>[] = [
  { id: "expiry", header: "Expiry", accessorFn: (r) => r.expiry.id, meta: { align: "left" }, cell: (c) => <span className="ui-mono">{shortExpiry(c.row.original.expiry)}</span> },
  { id: "days", header: "Days", accessorFn: (r) => r.expiry.days, meta: { className: WIDE_ONLY }, cell: (c) => <span className="ui-mono text-secondary-text">{c.row.original.expiry.days}</span> },
  {
    id: "name",
    header: "Type",
    accessorFn: (r) => r.name,
    meta: { align: "left" },
    cell: (c) => (
      <span title={c.row.original.description} className="inline-flex items-center gap-1.5 whitespace-nowrap">
        <span className="text-[12px] font-medium">{c.row.original.name}</span>
        <span className="rounded-[3px] border border-border px-1 text-[10px] leading-4 text-secondary-text">{c.row.original.view}</span>
      </span>
    ),
  },
  { id: "legs", header: "Legs", enableSorting: false, meta: { align: "left" }, cell: (c) => <LegChips legs={c.row.original.legs} baseExpiryId={c.row.original.expiry.id} /> },
  { id: "maxProfit", header: "Max profit", accessorFn: (r) => r.a.maxProfit ?? Infinity, sortingFn: "basic", cell: (c) => <span className="ui-mono text-up">{money(c.row.original.a.maxProfit)}</span> },
  { id: "maxLoss", header: "Max loss", accessorFn: (r) => r.a.maxLoss ?? -Infinity, sortingFn: "basic", cell: (c) => <span className="ui-mono text-down">{money(c.row.original.a.maxLoss)}</span> },
  {
    id: "rr",
    header: "Reward / risk",
    accessorFn: (r) => r.a.rewardRisk ?? -1,
    sortingFn: "basic",
    cell: (c) => <span className="ui-mono">{c.row.original.a.rewardRisk === null ? "—" : num(c.row.original.a.rewardRisk, 2)}</span>,
  },
  {
    id: "pop",
    header: () => <Term k="Chance of profit">Chance</Term>,
    accessorFn: (r) => r.a.pop,
    sortingFn: "basic",
    cell: (c) => {
      const p = Math.round(c.row.original.a.pop * 100)
      return (
        <span className="ui-mono inline-flex items-center justify-end gap-1.5">
          <span aria-hidden className="relative h-1 w-10 overflow-hidden rounded-full bg-[var(--bg-elevated)]">
            <span className="absolute inset-y-0 left-0 rounded-full bg-foreground/70" style={{ width: `${Math.min(100, Math.max(0, p))}%` }} />
          </span>
          {p}%
        </span>
      )
    },
  },
  { id: "premium", header: "Net premium", accessorFn: (r) => r.a.netPremium, sortingFn: "basic", meta: { className: WIDE_ONLY }, cell: (c) => <span className="ui-mono">{signedInr(c.row.original.a.netPremium, 0)}</span> },
  {
    id: "be",
    header: "Breakeven",
    accessorFn: (r) => r.a.breakevens[0] ?? 0,
    sortingFn: "basic",
    meta: { className: WIDE_ONLY },
    cell: (c) => <span className="ui-mono">{c.row.original.a.breakevens.map((b) => int(b)).join(" · ") || "—"}</span>,
  },
  {
    id: "fit",
    header: () => <Term k="IV rank">Suits cheap IV</Term>,
    accessorFn: (r) => r.ivFit,
    sortingFn: "basic",
    cell: (c) => {
      const f = c.row.original.ivFit
      return <span className={cn(f > 0 ? "text-foreground" : "text-secondary-text")}>{f > 0 ? "Yes" : f < 0 ? "No" : "Neutral"}</span>
    },
  },
]

const RANGE_COLUMN: ColumnDef<Row> = {
  id: "range",
  header: "In your range",
  accessorFn: (r) => r.range?.avg ?? 0,
  sortingFn: "basic",
  cell: (c) => {
    const r = c.row.original.range
    if (!r) return null
    return (
      <span className="ui-mono">
        <span className={toneClass(r.worst)}>{signedInr(r.worst, 0)}</span>
        {Math.round(r.worst) !== Math.round(r.best) && (
          <>
            <span className="text-secondary-text"> to </span>
            <span className={toneClass(r.best)}>{signedInr(r.best, 0)}</span>
          </>
        )}
      </span>
    )
  },
}

const align = (a?: string) => (a === "left" ? "text-left" : a === "center" ? "text-center" : "text-right")

export function Finder() {
  const { u, expiry, read } = useOptions()
  const load = useLoadIntoBuilder()
  const initial = (): Filters => ({
    view: read.bias,
    from: "",
    to: "",
    expiries: EXPIRIES.slice(0, 2).map((e) => e.id),
    excluded: [],
    maxLoss: "any",
    symmetric: false,
  })
  const [f, setF] = useState<Filters>(initial)
  const [sorting, setSorting] = useState<SortingState>([{ id: "pop", desc: true }])
  const [query, setQuery] = useState("")
  const [picked, setPicked] = useState<string | null>(null)

  const all = useMemo(
    () => buildCandidates(u, EXPIRIES.filter((e) => f.expiries.includes(e.id))),
    [u, f.expiries],
  )
  const range = rangeOf(f)
  const base: Row[] = useMemo(() => all
    .filter(
      (c) =>
        (f.view === "Any" || c.view === f.view) &&
        !f.excluded.includes(c.templateId) &&
        (!f.symmetric || c.symmetric) &&
        (f.maxLoss === "any" || (c.a.maxLoss !== null && (f.maxLoss === "capped" ? !c.a.naked : -c.a.maxLoss <= Number(f.maxLoss)))),
    )
    .map((c) => ({ ...c, range: range ? inRange(c, range[0], range[1], u) : null }))
    // With a price range set, only trades that make money on average inside it.
    .filter((c) => !c.range || c.range.avg > 0), [all, f.view, f.excluded, f.symmetric, f.maxLoss, range?.[0], range?.[1], u]) // eslint-disable-line react-hooks/exhaustive-deps
  // Every word typed must appear somewhere in the row (case-insensitive), e.g. "24700 ce".
  const rows = useMemo(() => {
    const terms = query.trim().toLowerCase().split(/\s+/).filter(Boolean)
    return terms.length ? base.filter((r) => { const text = haystack(r); return terms.every((t) => text.includes(t)) }) : base
  }, [base, query])
  // Rendering 1,000+ rows at once froze the page; show the best first and add more on demand.
  const [shown, setShown] = useState(120)

  // The range column sits next to the strategy it describes.
  const columns = range ? [...BASE.slice(0, 4), RANGE_COLUMN, ...BASE.slice(4)] : BASE

  // eslint-disable-next-line react-hooks/incompatible-library
  const table = useReactTable({
    data: rows,
    columns,
    state: { sorting },
    onSortingChange: setSorting,
    getCoreRowModel: getCoreRowModel(),
    getSortedRowModel: getSortedRowModel(),
  })

  const open = (r: Row) => {
    setPicked(r.id)
    load({ name: r.name, legs: r.legs, expiryId: r.expiry.id === expiry.id ? undefined : r.expiry.id })
    toast.success(`${r.name} loaded into the builder`)
  }

  return (
    <div className="@container/finder flex min-h-0 flex-1 flex-col">
      <FinderFilters
        f={f}
        set={(p) => setF((prev) => ({ ...prev, ...p }))}
        onReset={() => setF(initial())}
        query={query}
        onQuery={setQuery}
      />
      <div className="ui-scroll min-h-0 flex-1 overflow-auto">
        <table aria-label="Strategy finder results" className="w-full border-collapse text-[12px]">
          <thead>
            {table.getHeaderGroups().map((g) => (
              <tr key={g.id}>
                {g.headers.map((h) => {
                  const meta = h.column.columnDef.meta
                  const sorted = h.column.getIsSorted()
                  const content = flexRender(h.column.columnDef.header, h.getContext())
                  return (
                    <th
                      key={h.id}
                      aria-sort={sorted === "asc" ? "ascending" : sorted === "desc" ? "descending" : undefined}
                      className={cn(
                        "sticky top-0 z-[1] h-7 border-b border-border bg-background px-2 text-[11px] font-medium whitespace-nowrap text-secondary-text",
                        align(meta?.align),
                        meta?.className,
                      )}
                    >
                      {h.column.getCanSort() ? (
                        <button type="button" onClick={h.column.getToggleSortingHandler()} className="inline-flex items-center gap-1 hover:text-foreground">
                          {content}
                          {sorted === "asc" && <ArrowUp className="size-3" />}
                          {sorted === "desc" && <ArrowDown className="size-3" />}
                        </button>
                      ) : (
                        content
                      )}
                    </th>
                  )
                })}
              </tr>
            ))}
          </thead>
          <tbody>
            {table.getRowModel().rows.slice(0, shown).map((r) => (
              <tr
                key={r.id}
                onClick={() => open(r.original)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault()
                    open(r.original)
                  }
                }}
                tabIndex={0}
                className={cn(
                  "h-[30px] cursor-pointer border-b border-border hover:bg-[var(--row-hover)] focus-visible:bg-[var(--row-hover)] focus-visible:outline-none",
                  picked === r.original.id && "bg-[var(--row-hover)]",
                )}
              >
                {r.getVisibleCells().map((c) => (
                  <td
                    key={c.id}
                    className={cn("px-2 py-0 align-middle whitespace-nowrap", align(c.column.columnDef.meta?.align), c.column.columnDef.meta?.className)}
                  >
                    {flexRender(c.column.columnDef.cell, c.getContext())}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
        {rows.length > shown && (
          <button type="button" onClick={() => setShown((n) => n + 200)} className="w-full py-1.5 text-[12px] text-secondary-text hover:text-foreground">
            Show {Math.min(200, rows.length - shown)} more of {rows.length - shown}
          </button>
        )}
        {rows.length === 0 &&
          (query.trim() && base.length > 0 ? (
            <p className="t-body py-8 text-center text-secondary-text">
              No strategy matches “{query.trim()}”.{" "}
              <button type="button" onClick={() => setQuery("")} className="text-foreground underline underline-offset-2 hover:opacity-80">
                Clear search
              </button>
            </p>
          ) : (
            <p className="t-body py-8 text-center text-secondary-text">No trade matches these filters. Widen the max loss, add an expiry or clear the price range.</p>
          ))}
      </div>
      <p className="t-micro shrink-0 whitespace-nowrap border-t border-border py-1" aria-live="polite" title="Click a row to load it into the builder">
        <span className="ui-mono text-foreground">{rows.length}</span> of <span className="ui-mono">{base.length}</span> trades{range ? " in your range" : ""}
      </p>
    </div>
  )
}
