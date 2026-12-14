import { useMemo } from "react"
import type { ColumnDef } from "@tanstack/react-table"
import { PillTabs } from "@/components/tv/controls"
import { DataTable } from "@/components/tv/DataTable"
import type { OptType } from "@/data/mock"
import { num, oiShort, pct, signed, toneClass } from "@/lib/format"
import { cn } from "@/lib/utils"
import { BUILD, buildDirection, Card, Direction, sideName, sideTone, signedOi, type Build } from "../common"
import type { StrikeChange } from "./changes"

const QUADRANTS: Build[] = ["SB", "LB", "LU", "SC"]

/** The four build-up types as one tile row. Click a tile to filter the contract table beside it. */
export function BuildupTiles({ rows, picked, onPick }: { rows: StrikeChange[]; picked: Build | null; onPick: (b: Build | null) => void }) {
  return (
    <div className="grid shrink-0 grid-cols-2 border-b border-l border-border @3xl:grid-cols-4" role="group" aria-label="Filter by build-up type">
      {QUADRANTS.map((code) => {
        const hits = rows.filter((r) => r.build === code)
        const calls = hits.filter((r) => r.side === "CE").length
        const puts = hits.length - calls
        const bullish = buildDirection(code, "CE") === "up"
        return (
          <button
            key={code}
            type="button"
            aria-pressed={picked === code}
            onClick={() => onPick(picked === code ? null : code)}
            className={cn("flex min-w-0 flex-col items-start gap-0.5 border-r border-b border-border px-3 py-2 text-left hover:bg-[var(--row-hover)]", picked === code && "bg-brand-soft")}
          >
            <span className="t-label flex items-center gap-2">
              <span aria-hidden className={cn("size-2 shrink-0 rounded-full", bullish ? "bg-up" : "bg-down")} />
              {BUILD[code].label}
              <span className="t-micro font-normal">{BUILD[code].rule}</span>
            </span>
            <span className="t-micro truncate font-normal">
              <span className={sideTone("CE")}>
                {calls} {calls === 1 ? "call" : "calls"}
              </span>
              {" · "}
              <span className={sideTone("PE")}>
                {puts} {puts === 1 ? "put" : "puts"}
              </span>
              {" · "}
              <span className="ui-mono">{signedOi(hits.reduce((a, r) => a + r.oiChg, 0))}</span>
            </span>
          </button>
        )
      })}
    </div>
  )
}

/** Contract table for the chosen build-up and side. Its own scroll is the only one in this view. */
export function BuildupTable({
  rows,
  picked,
  onPick,
  side,
  onSide,
}: {
  rows: StrikeChange[]
  picked: Build | null
  onPick: (b: Build | null) => void
  side: "all" | OptType
  onSide: (s: "all" | OptType) => void
}) {
  const shown = useMemo(() => rows.filter((r) => (!picked || r.build === picked) && (side === "all" || r.side === side)), [rows, picked, side])

  const columns = useMemo<ColumnDef<StrikeChange>[]>(
    () => [
      {
        accessorKey: "strike",
        header: "Strike",
        meta: { align: "left" },
        cell: ({ row }) => (
          <span className="ui-mono font-semibold">
            {num(row.original.strike, 0)} <span className={cn("font-normal", sideTone(row.original.side))}>{sideName(row.original.side)}</span>
          </span>
        ),
      },
      { accessorKey: "oi", header: "OI", cell: ({ row }) => <span className="ui-mono">{oiShort(row.original.oi)}</span> },
      { accessorKey: "oiChg", header: "OI change", cell: ({ row }) => <span className={cn("ui-mono", toneClass(row.original.oiChg))}>{signedOi(row.original.oiChg)}</span> },
      {
        accessorKey: "priceChg",
        header: "Premium",
        cell: ({ row }) => (
          <span className={cn("ui-mono", toneClass(row.original.priceChg))}>
            {signed(row.original.priceChg)} ({pct(row.original.pricePct, 1)})
          </span>
        ),
      },
      { accessorKey: "build", header: "Build-up", meta: { align: "left" }, cell: ({ row }) => BUILD[row.original.build].label },
      { id: "reads", header: "For index", meta: { align: "left" }, enableSorting: false, cell: ({ row }) => <Direction tone={buildDirection(row.original.build, row.original.side)} /> },
    ],
    [],
  )

  return (
    <Card
      className="min-h-0"
      title="Contracts"
      hint={`${shown.length} shown${picked ? ` · ${BUILD[picked].label}` : ""}`}
      actions={
        <>
          <PillTabs<"all" | OptType>
            size="sm"
            label="Calls or puts"
            value={side}
            onChange={onSide}
            options={[
              { value: "all", label: "All" },
              { value: "CE", label: "Calls" },
              { value: "PE", label: "Puts" },
            ]}
          />
          {picked && (
            <button type="button" className="t-micro underline underline-offset-4 hover:text-foreground" onClick={() => onPick(null)}>
              Clear filter
            </button>
          )}
        </>
      }
    >
      <div className="ui-scroll min-h-0 flex-1 overflow-auto">
        <DataTable data={shown} columns={columns} label="Build-up by strike" empty="No strikes with this build-up in the chosen period." />
      </div>
    </Card>
  )
}
