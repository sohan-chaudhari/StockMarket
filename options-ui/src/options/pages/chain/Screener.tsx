import { useMemo, useState, type ReactNode } from "react"
import { flexRender, getCoreRowModel, getSortedRowModel, useReactTable, type ColumnDef, type SortingState } from "@tanstack/react-table"
import { ArrowDown, ArrowUp, Rows3 } from "lucide-react"
import { FilterSelect, MiniToggle } from "@/components/tv/controls"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import type { Leg, OptType, Underlying } from "@/data/mock"
import { int, num, oiShort, pct, toneClass } from "@/lib/format"
import { cn } from "@/lib/utils"
import { activity, around, expiryById, expiryOptions, fullChain, legOf, moneyness, shortDate } from "./data"
import type { AddToBuilder, ShowInChain, Sides } from "./types"
import { useWidth } from "./useWidth"

type Preset = "all" | "volume" | "oi" | "cheap" | "iv"

interface ScreenRow extends Leg {
  id: string
  strike: number
  type: OptType
  money: "ITM" | "ATM" | "OTM"
}

/** Value that a quarter of the list is at or above. */
const topQuarter = (values: number[]) => [...values].sort((a, b) => b - a)[Math.floor(values.length / 4)] ?? 0

const PRESETS: Record<Preset, { label: string; rule: string; sort: SortingState; test: (all: ScreenRow[], u: Underlying) => (r: ScreenRow) => boolean }> = {
  all: { label: "All", rule: "Every strike within ±12 strikes of the index.", sort: [{ id: "strike", desc: false }], test: () => () => true },
  volume: {
    label: "High volume",
    rule: "The busiest quarter of strikes by contracts traded today.",
    sort: [{ id: "volume", desc: true }],
    test: (all) => {
      const min = topQuarter(all.map((r) => r.volume))
      return (r) => r.volume >= min
    },
  },
  oi: {
    label: "Big OI build-up",
    rule: "Strikes where the most new positions were added today.",
    sort: [{ id: "oiChg", desc: true }],
    test: (all) => {
      const min = topQuarter(all.filter((r) => r.oiChg > 0).map((r) => r.oiChg))
      return (r) => r.oiChg > 0 && r.oiChg >= min
    },
  },
  cheap: {
    label: "Cheap premium",
    rule: "Quoted premium between ₹2 and ₹60 (times the lot size for one lot). A low premium can still lose the whole amount paid.",
    sort: [{ id: "ltp", desc: false }],
    test: () => (r) => r.ltp >= 2 && r.ltp <= 60,
  },
  iv: {
    label: "High IV",
    rule: "IV at least 1 point above the at-the-money level: these premiums are relatively expensive.",
    sort: [{ id: "iv", desc: true }],
    test: (_, u) => (r) => r.iv >= u.atmIv * 100 + 1,
  },
}

/** Column definition used by the compact table below. */
interface Col {
  id: string
  label: string
  /** Shown as a native tooltip on the header. */
  hint?: string
  left?: boolean
  sortable?: boolean
  /** Hidden when the panel is narrower than this many px. */
  min: number
  value?: (r: ScreenRow) => number | string
  render: (r: ScreenRow) => ReactNode
}

function NumberFilter({ label, title, value, onChange, step }: { label: string; title: string; value: string; onChange: (v: string) => void; step: number }) {
  return (
    <label className="flex items-center gap-1" title={title}>
      <span className="whitespace-nowrap text-[11px] text-secondary-text">{label}</span>
      <Input
        type="number"
        inputMode="decimal"
        min={0}
        step={step}
        value={value}
        placeholder="Any"
        aria-label={title}
        onChange={(e) => onChange(e.target.value)}
        className="ui-mono h-6 w-16 px-1.5 text-[12px]"
      />
    </label>
  )
}

export function Screener({
  u,
  expiryId,
  onExpiry,
  onAdd,
  onShow,
}: {
  u: Underlying
  expiryId: string
  onExpiry: (id: string) => void
  onAdd: AddToBuilder
  onShow: ShowInChain
}) {
  const [preset, setPreset] = useState<Preset>("all")
  const [sorting, setSorting] = useState<SortingState>(PRESETS.all.sort)
  const [side, setSide] = useState<Sides>("both")
  const [minOi, setMinOi] = useState("")
  const [premiumFrom, setPremiumFrom] = useState("")
  const [premiumTo, setPremiumTo] = useState("")
  const [setBox, width] = useWidth()

  const pickPreset = (p: Preset) => {
    setPreset(p)
    setSorting(PRESETS[p].sort)
  }

  const all = useMemo(
    () =>
      around(u, fullChain(u, expiryById(expiryId)), 12).flatMap((r) =>
        (["CE", "PE"] as const).map((type) => ({ ...legOf(r, type), id: `${r.strike}-${type}`, strike: r.strike, type, money: moneyness(u, type, r.strike) })),
      ),
    [u, expiryId],
  )

  const rows = useMemo(() => {
    const test = PRESETS[preset].test(all, u)
    return all.filter(
      (r) =>
        test(r) &&
        (side === "both" || r.type === side) &&
        (!minOi || r.oi >= Number(minOi) * 1e5) &&
        (!premiumFrom || r.ltp >= Number(premiumFrom)) &&
        (!premiumTo || r.ltp <= Number(premiumTo)),
    )
  }, [all, u, preset, side, minOi, premiumFrom, premiumTo])

  const filtered = preset !== "all" || side !== "both" || minOi !== "" || premiumFrom !== "" || premiumTo !== ""
  const reset = () => {
    pickPreset("all")
    setSide("both")
    setMinOi("")
    setPremiumFrom("")
    setPremiumTo("")
  }

  const signed = (v: number) => `${v >= 0 ? "+" : "-"}${oiShort(Math.abs(v))}`
  const cols: Col[] = [
    {
      id: "strike",
      label: "Strike",
      left: true,
      min: 0,
      value: (r) => r.strike,
      render: (r) => (
        <span className="flex items-baseline gap-1.5">
          <span className={cn("ui-mono font-semibold", r.type === "CE" ? "text-[var(--oi-call)]" : "text-[var(--oi-put)]")}>
            {int(r.strike)} {r.type}
          </span>
          <span className="text-[11px] text-secondary-text">{r.money}</span>
        </span>
      ),
    },
    { id: "ltp", label: "LTP", min: 0, value: (r) => r.ltp, render: (r) => <span className="ui-mono">{num(r.ltp)}</span> },
    {
      id: "chgPct",
      label: "Chg%",
      min: 520,
      value: (r) => r.chgPct,
      render: (r) => <span className={cn("ui-mono", toneClass(r.chgPct))}>{pct(r.chgPct, 1)}</span>,
    },
    { id: "volume", label: "Vol", min: 0, value: (r) => r.volume, render: (r) => <span className="ui-mono">{oiShort(r.volume)}</span> },
    { id: "oi", label: "OI", min: 0, value: (r) => r.oi, render: (r) => <span className="ui-mono">{oiShort(r.oi)}</span> },
    {
      id: "oiChg",
      label: "OI chg",
      hint: "New positions added or closed since yesterday. Positive = more positions opened.",
      min: 600,
      value: (r) => r.oiChg,
      render: (r) => <span className={cn("ui-mono", toneClass(r.oiChg))}>{signed(r.oiChg)}</span>,
    },
    {
      id: "iv",
      label: "IV",
      hint: "Implied volatility: how big a move the option price implies.",
      min: 700,
      value: (r) => r.iv,
      render: (r) => <span className="ui-mono">{num(r.iv, 1)}</span>,
    },
    { id: "delta", label: "Delta", min: 780, value: (r) => r.delta, render: (r) => <span className="ui-mono">{num(r.delta)}</span> },
    {
      id: "activity",
      label: "What's happening",
      left: true,
      sortable: false,
      min: 940,
      render: (r) => {
        const text = activity(r)
        return (
          <span className="block max-w-[240px] truncate text-secondary-text" title={text}>
            {text}
          </span>
        )
      },
    },
    {
      id: "actions",
      label: "Add",
      sortable: false,
      min: 0,
      render: (r) => (
        <span className="inline-flex items-center justify-end gap-1">
          <Button
            size="xs"
            variant="buy"
            className="h-5 px-2 text-[11px]"
            aria-label={`Buy ${int(r.strike)} ${r.type}: add to builder`}
            onClick={() => onAdd({ expiryId, side: "BUY", type: r.type, strike: r.strike, price: r.ltp })}
          >
            Buy
          </Button>
          <Button
            size="xs"
            variant="sell"
            className="h-5 px-2 text-[11px]"
            aria-label={`Sell ${int(r.strike)} ${r.type}: add to builder`}
            onClick={() => onAdd({ expiryId, side: "SELL", type: r.type, strike: r.strike, price: r.ltp })}
          >
            Sell
          </Button>
          <Button
            size="icon-xs"
            variant="ghost"
            className="size-5"
            title="Show in chain"
            aria-label={`Show ${int(r.strike)} ${r.type} in the chain`}
            onClick={() => onShow(expiryId, r.strike, r.type)}
          >
            <Rows3 />
          </Button>
        </span>
      ),
    },
  ]

  const visible = cols.filter((c) => width >= c.min)
  const colById = new Map(visible.map((c) => [c.id, c]))

  const columns: ColumnDef<ScreenRow>[] = visible.map((c) => ({
    id: c.id,
    header: c.label,
    accessorFn: (r) => (c.value ? c.value(r) : 0),
    cell: ({ row }) => c.render(row.original),
    enableSorting: c.sortable !== false && c.value !== undefined,
  }))

  // eslint-disable-next-line react-hooks/incompatible-library
  const table = useReactTable({
    data: rows,
    columns,
    state: { sorting },
    onSortingChange: setSorting,
    getCoreRowModel: getCoreRowModel(),
    getSortedRowModel: getSortedRowModel(),
  })

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex shrink-0 flex-wrap items-center gap-1.5 py-1">
        <MiniToggle
          label="Ready-made screens"
          value={preset}
          onChange={pickPreset}
          options={(Object.keys(PRESETS) as Preset[]).map((p) => ({ value: p, label: PRESETS[p].label, title: PRESETS[p].rule }))}
        />
        <FilterSelect label="Expiry" value={expiryId} onChange={onExpiry} options={expiryOptions()} className="h-6 px-2 text-[12px]" />
        <FilterSelect
          label="Calls or puts"
          value={side}
          onChange={setSide}
          className="h-6 px-2 text-[12px]"
          options={[
            { value: "both", label: "Calls and puts" },
            { value: "CE", label: "Calls" },
            { value: "PE", label: "Puts" },
          ]}
        />
        <NumberFilter label="Min OI (lakh)" title="Minimum open interest, in lakh contracts" value={minOi} onChange={setMinOi} step={0.1} />
        <NumberFilter label="₹ from" title="Minimum LTP in rupees" value={premiumFrom} onChange={setPremiumFrom} step={5} />
        <NumberFilter label="to" title="Maximum LTP in rupees" value={premiumTo} onChange={setPremiumTo} step={5} />
        {filtered && (
          <button type="button" onClick={reset} className="text-[11px] text-secondary-text hover:text-foreground">
            Reset
          </button>
        )}
        <span className="ml-auto text-[11px] text-secondary-text" aria-live="polite">
          <span className="ui-mono">{rows.length}</span> {rows.length === 1 ? "strike" : "strikes"} · {shortDate(expiryById(expiryId))}
        </span>
      </div>
      <p className="shrink-0 truncate pb-1 text-[11px] text-secondary-text" title={PRESETS[preset].rule}>
        {PRESETS[preset].rule}
      </p>
      <div ref={setBox} className="ui-scroll min-h-0 flex-1 overflow-auto">
        <table className="w-full border-collapse text-[12px]" aria-label="Screener results">
          <thead className="sticky top-0 z-[1] bg-background">
            {table.getHeaderGroups().map((g) => (
              <tr key={g.id}>
                {g.headers.map((h) => {
                  const meta = colById.get(h.column.id)
                  const sorted = h.column.getIsSorted()
                  return (
                    <th
                      key={h.id}
                      title={meta?.hint}
                      aria-sort={sorted === "asc" ? "ascending" : sorted === "desc" ? "descending" : undefined}
                      className={cn(
                        "h-6 border-b border-border px-2 text-[11px] font-medium whitespace-nowrap text-secondary-text",
                        meta?.left ? "text-left" : "text-right",
                      )}
                    >
                      {h.column.getCanSort() ? (
                        <button type="button" onClick={h.column.getToggleSortingHandler()} className="inline-flex items-center gap-0.5 hover:text-foreground">
                          {flexRender(h.column.columnDef.header, h.getContext())}
                          {sorted === "asc" && <ArrowUp className="size-2.5" />}
                          {sorted === "desc" && <ArrowDown className="size-2.5" />}
                        </button>
                      ) : (
                        flexRender(h.column.columnDef.header, h.getContext())
                      )}
                    </th>
                  )
                })}
              </tr>
            ))}
          </thead>
          <tbody>
            {table.getRowModel().rows.map((r) => (
              <tr key={r.id} className="h-[26px] border-b border-border/60 hover:bg-[var(--row-hover)]">
                {r.getVisibleCells().map((c) => (
                  <td key={c.id} className={cn("px-2 py-0 align-middle whitespace-nowrap", colById.get(c.column.id)?.left ? "text-left" : "text-right")}>
                    {flexRender(c.column.columnDef.cell, c.getContext())}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
        {rows.length === 0 && <p className="py-6 text-center text-[12px] text-secondary-text">No strikes match. Widen the premium range or lower the minimum OI.</p>}
      </div>
    </div>
  )
}
