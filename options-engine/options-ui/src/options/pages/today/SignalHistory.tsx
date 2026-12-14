import { useMemo } from "react"
import type { ColumnDef } from "@tanstack/react-table"
import { FilterSelect } from "@/components/tv/controls"
import { DataTable } from "@/components/tv/DataTable"
import { Button } from "@/components/ui/button"
import { inr, pct, toneClass } from "@/lib/format"
import { cn } from "@/lib/utils"
import { type PastFilters, type CallFilter, type Period, type ResultFilter, NO_FILTERS, isFiltered } from "./history"
import { type Signal } from "./data"
import { outcomeText } from "./rules"

const columns: ColumnDef<Signal>[] = [
  {
    id: "time",
    header: "Time",
    accessorFn: (s) => s.ts,
    cell: (c) => <span className="ui-mono">{c.row.original.when}</span>,
    meta: { align: "left" },
  },
  {
    accessorKey: "call",
    header: "Call",
    meta: { align: "left" },
    cell: (c) => {
      const { call } = c.row.original
      const tone = call === "BUY CALL" ? "ui-text-green" : call === "BUY PUT" ? "ui-text-red" : "text-warn"
      return (
        <span className={cn("font-medium", tone)}>
          {call === "WAIT" ? "Wait" : call === "BUY CALL" ? "Buy call" : "Buy put"}
        </span>
      )
    },
  },
  {
    id: "strike",
    header: "Strike",
    accessorFn: (s) => (s.type ? s.strike : 0),
    cell: ({ row: { original: s } }) => (
      <span className="ui-mono">{s.type ? `${s.strike} ${s.type}` : "–"}</span>
    ),
  },
  {
    accessorKey: "entry",
    header: "Premium",
    cell: ({ row: { original: s } }) => <span className="ui-mono">{s.type ? inr(s.entry) : "–"}</span>,
  },
  {
    accessorKey: "score",
    header: "Score",
    cell: (c) => <span className="ui-mono">{c.row.original.score}</span>,
  },
  {
    id: "result",
    header: "Result",
    accessorFn: (s) => s.pnlPct ?? undefined,
    sortUndefined: "last",
    cell: ({ row: { original: s } }) => (
      <span>
        <span className="text-secondary-text">{outcomeText(s)}</span>
        {s.pnlPct !== null && (
          <span className={cn("ui-mono ml-2 inline-block min-w-[56px]", toneClass(s.pnlPct))}>{pct(s.pnlPct, 1)}</span>
        )}
      </span>
    ),
  },
]

/** The three past-call filters, shown on the tab row beside "Past calls". */
export function PastCallsFilters({
  value,
  onChange,
}: {
  value: PastFilters
  onChange: (f: PastFilters) => void
}) {
  const set = <K extends keyof PastFilters>(k: K, v: PastFilters[K]) => onChange({ ...value, [k]: v })
  return (
    <div className="flex flex-wrap items-center gap-2">
      <FilterSelect
        label="Period"
        value={value.period}
        onChange={(v: Period) => set("period", v)}
        options={[
          { value: "all", label: "All dates" },
          { value: "week", label: "This week" },
          { value: "today", label: "Today" },
        ]}
      />
      <FilterSelect
        label="Call type"
        value={value.call}
        onChange={(v: CallFilter) => set("call", v)}
        options={[
          { value: "all", label: "All calls" },
          { value: "BUY CALL", label: "Buy call" },
          { value: "BUY PUT", label: "Buy put" },
          { value: "WAIT", label: "Wait" },
        ]}
      />
      <FilterSelect
        label="Result"
        value={value.result}
        onChange={(v: ResultFilter) => set("result", v)}
        options={[
          { value: "all", label: "All results" },
          { value: "won", label: "Made money" },
          { value: "lost", label: "Lost money" },
          { value: "open", label: "Still open" },
        ]}
      />
      {isFiltered(value) && (
        <Button variant="ghost" size="sm" onClick={() => onChange(NO_FILTERS)}>
          Clear
        </Button>
      )}
    </div>
  )
}

/** The past calls that match the filters. Selecting a row shows that call in the call panel. */
export function PastCallsTable({
  signals,
  selectedId,
  onSelect,
}: {
  signals: Signal[]
  selectedId: string
  onSelect: (id: string) => void
}) {
  const closed = useMemo(() => signals.filter((s) => s.pnlPct !== null && s.outcome !== "open"), [signals])
  const won = closed.filter((s) => s.pnlPct! > 0).length

  return (
    <div className="flex h-full min-w-0 flex-col">
      <p className="t-micro shrink-0 pb-1 font-normal">
        {closed.length ? (
          <>
            <span className="ui-mono">{won}</span> of <span className="ui-mono">{closed.length}</span> finished calls
            made money. Select a row to see it.
          </>
        ) : (
          "How earlier calls turned out. Select a row to see it."
        )}
      </p>
      <div className="min-h-0 flex-1">
        <DataTable
          label="Past model calls"
          data={signals}
          columns={columns}
          maxHeight={132}
          initialSort={[{ id: "time", desc: true }]}
          onRowClick={(s) => onSelect(s.id)}
          rowClassName={(s) => (s.id === selectedId ? "bg-brand-soft" : undefined)}
          empty="No calls match these filters."
        />
      </div>
    </div>
  )
}
