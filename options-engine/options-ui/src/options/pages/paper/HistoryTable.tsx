import { useState } from "react"
import type { ColumnDef } from "@tanstack/react-table"
import { Download, History } from "lucide-react"
import { FilterSelect } from "@/components/tv/controls"
import { DataTable } from "@/components/tv/DataTable"
import { Button } from "@/components/ui/button"
import { num, pct, signedInr, toneClass } from "@/lib/format"
import { cn } from "@/lib/utils"
import { EXIT_LABELS, fmtDateTime, type ExitReason, type Trade } from "./data"
import { downloadCsv, filterTrades, NO_FILTERS, type Filters } from "./history"
import { usePaper } from "./store"
import { traceFor, TraceSheet, type TraceTarget } from "./TraceSheet"

/** Closed trades, one line each. Fills the pane and scrolls inside it. */
export function HistoryTable({ filters, onChange }: { filters: Filters; onChange: (f: Filters) => void }) {
  const state = usePaper()
  const [trace, setTrace] = useState<TraceTarget | null>(null)
  const rows = filterTrades(state.closed, filters)
  const net = rows.reduce((a, t) => a + t.pnl, 0)
  const filtered = Object.values(filters).some((v) => v !== "all")
  const reasons = [...new Set(state.closed.map((t) => t.reason))]
  const set = <K extends keyof Filters>(k: K) => (v: Filters[K]) => onChange({ ...filters, [k]: v })

  const openTrace = (t: Trade) => {
    const meta = state.meta[t.id]
    setTrace({
      title: t.contract,
      subtitle: `${t.source === "ALGO" ? "Auto-trade" : "Manual"} · ${t.lots} lot${t.lots > 1 ? "s" : ""} · ${signedInr(t.pnl, 0)}`,
      events: meta ? [...meta.events.filter((e) => e.kind !== "exit"), traceFor(t).at(-1)!] : traceFor(t),
    })
  }

  const columns: ColumnDef<Trade>[] = [
    {
      id: "closed",
      header: "Closed",
      accessorKey: "exitAt",
      meta: { align: "left" },
      cell: ({ row: { original: t } }) => <span className="ui-mono text-secondary-text">{fmtDateTime(t.exitAt)}</span>,
    },
    {
      id: "contract",
      header: "Contract",
      accessorKey: "contract",
      meta: { align: "left" },
      cell: ({ row: { original: t } }) => <span className="t-label">{t.contract}</span>,
    },
    {
      id: "order",
      header: "Order",
      accessorKey: "source",
      meta: { align: "left" },
      cell: ({ row: { original: t } }) => (
        <span className="t-micro font-normal">
          {t.source === "ALGO" ? "Auto" : "Manual"} · {t.side === "BUY" ? "bought" : "sold"} {t.lots} lot{t.lots > 1 ? "s" : ""}
        </span>
      ),
    },
    {
      id: "held",
      header: "Held",
      accessorFn: (t) => t.exitAt - t.entryAt,
      cell: ({ row: { original: t } }) => <span className="ui-mono text-secondary-text">{Math.round((t.exitAt - t.entryAt) / 60_000)}m</span>,
    },
    { id: "entry", header: "Entry", accessorKey: "entry", cell: ({ row: { original: t } }) => <span className="ui-mono">{num(t.entry)}</span> },
    { id: "exit", header: "Exit", accessorKey: "exit", cell: ({ row: { original: t } }) => <span className="ui-mono">{num(t.exit)}</span> },
    {
      id: "pnl",
      header: "P&L",
      accessorKey: "pnl",
      cell: ({ row: { original: t } }) => <span className={cn("ui-mono font-semibold", toneClass(t.pnl))}>{signedInr(t.pnl, 0)}</span>,
    },
    { id: "pct", header: "P&L %", accessorKey: "pnlPct", cell: ({ row: { original: t } }) => <span className={cn("ui-mono", toneClass(t.pnlPct))}>{pct(t.pnlPct, 1)}</span> },
    {
      id: "reason",
      header: "Why it closed",
      accessorFn: (t) => EXIT_LABELS[t.reason].label,
      meta: { align: "left" },
      cell: ({ row: { original: t } }) => <span title={EXIT_LABELS[t.reason].help}>{EXIT_LABELS[t.reason].label}</span>,
    },
    {
      id: "trace",
      header: () => <span className="sr-only">Trade history</span>,
      enableSorting: false,
      cell: ({ row: { original: t } }) => (
        <Button variant="ghost" size="icon-sm" aria-label={`Trade history of ${t.contract}, closed ${fmtDateTime(t.exitAt)}`} title="Trade history, step by step" onClick={() => openTrace(t)}>
          <History />
        </Button>
      ),
    },
  ]

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="mb-2 flex shrink-0 flex-wrap items-center gap-2">
        <FilterSelect<Filters["period"]>
          label="Period"
          value={filters.period}
          onChange={set("period")}
          options={[
            { value: "all", label: "All time" },
            { value: "today", label: "Today" },
            { value: "7", label: "Last 7 days" },
            { value: "30", label: "Last 30 days" },
          ]}
        />
        <FilterSelect<Filters["source"]>
          label="Placed by"
          value={filters.source}
          onChange={set("source")}
          options={[
            { value: "all", label: "Auto and manual" },
            { value: "ALGO", label: "Auto only" },
            { value: "MANUAL", label: "Manual only" },
          ]}
        />
        <FilterSelect<Filters["result"]>
          label="Result"
          value={filters.result}
          onChange={set("result")}
          options={[
            { value: "all", label: "Wins and losses" },
            { value: "win", label: "Wins only" },
            { value: "loss", label: "Losses only" },
          ]}
        />
        <FilterSelect<Filters["type"]>
          label="Calls or puts"
          value={filters.type}
          onChange={set("type")}
          options={[
            { value: "all", label: "Calls and puts" },
            { value: "CE", label: "Calls" },
            { value: "PE", label: "Puts" },
          ]}
        />
        <FilterSelect<Filters["reason"]>
          label="Why it closed"
          value={filters.reason}
          onChange={set("reason")}
          options={[{ value: "all" as const, label: "Any reason" }, ...reasons.map((r: ExitReason) => ({ value: r, label: EXIT_LABELS[r].label }))]}
        />
        {filtered && (
          <Button variant="ghost" className="ctl" onClick={() => onChange(NO_FILTERS)}>
            Clear
          </Button>
        )}
        <span className="t-micro ml-auto">
          <span className="ui-mono">{rows.length}</span> trades · net <span className={cn("ui-mono", toneClass(net))}>{signedInr(net, 0)}</span>
        </span>
        <Button variant="outline" className="ctl" disabled={!rows.length} onClick={() => downloadCsv(rows)}>
          <Download /> CSV
        </Button>
      </div>
      <div className="ov-pane min-h-0 flex-1">
        <DataTable label="Closed trades" data={rows} columns={columns} empty="No trades match these filters." />
      </div>
      <TraceSheet target={trace} onClose={() => setTrace(null)} />
    </div>
  )
}
