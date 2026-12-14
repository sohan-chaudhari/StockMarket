import { isLiveFeed } from "@/data/live"
import { closeOptionPosition, setOptionLimits } from "@/data/portfolio"
import { useState } from "react"
import { toast } from "sonner"
import { FilterSelect } from "@/components/tv/controls"
import { DataTable } from "@/components/tv/DataTable"
import { Button } from "@/components/ui/button"
import { num } from "@/lib/format"
import { useOptions } from "@/options/context"
import { orderError } from "@/options/shared/orders"
import { NOW } from "./data"
import { orderColumns } from "./columns"
import { ConfirmDialog, EditDialog, type Levels } from "./OrderDialogs"
import { RiskLine } from "./Greeks"
import { openRows, orderRows, traceTarget, type OrderRow, type Status } from "./rows"
import type { RowAction } from "./RowActions"
import { addEvent, metaFor, recordClose, setPaper, usePaper } from "./store"
import { TraceSheet, type TraceTarget } from "./TraceSheet"

type Filter = "all" | Status

/** "positions": open trades only. "orders": today's order book with a status filter. */
export function PositionsTab({ view, onNewOrder }: { view: "positions" | "orders"; onNewOrder: () => void }) {
  const { positions, setPositions } = useOptions()
  const state = usePaper()
  const [filter, setFilter] = useState<Filter>("all")
  const [dialog, setDialog] = useState<{ type: "edit" | "close"; row: OrderRow } | null>(null)
  const [trace, setTrace] = useState<TraceTarget | null>(null)

  const open = openRows(state, positions)
  const all = orderRows(state, positions)
  const visible = filter === "all" ? all : all.filter((r) => r.status === filter)

  const act = (a: RowAction, row: OrderRow) => (a === "trace" ? setTrace(traceTarget(row)) : setDialog({ type: a, row }))

  const save = (row: OrderRow, v: Levels) => {
    const text = `Stop-loss ${v.sl ? `₹${num(v.sl)}` : "none"}, target ${v.tp ? `₹${num(v.tp)}` : "none"}.`
    if (isLiveFeed() && row.status === "open") {
      // Our portfolio's TP/SL engine watches these (server-side, every 2 s).
      setOptionLimits(row.id, v.sl ?? null, v.tp ?? null)
        .then(() => {
          addEvent(row.id, { kind: "stop", title: "You changed stop-loss and target", detail: text })
          toast.success("Stop-loss and target saved", { description: row.contract })
        })
        .catch((e: Error) => toast.error("Not saved", { description: e.message }))
      setDialog(null)
      return null
    }
    if (row.status === "open") {
      setPositions((prev) => prev.map((p) => (p.id === row.id ? { ...p, sl: v.sl, tp: v.tp } : p)))
      addEvent(row.id, { kind: "stop", title: "You changed stop-loss and target", detail: text })
      toast.success("Stop-loss and target saved", { description: row.contract })
    } else if (v.limit != null && row.last != null && v.limit >= row.last) {
      // The new limit is at or above the market, so the order fills straight away.
      const fill = row.last
      const problem = orderError({ contract: row.contract, lots: row.lots, lotSize: row.lotSize, price: fill, sl: v.sl, tp: v.tp, positions, closed: state.closed, maxPositions: state.config.max_concurrent_orders })
      if (problem) return problem
      setPositions((prev) => [...prev, { id: row.id, contract: row.contract, side: row.side, lots: row.lots, lotSize: row.lotSize, entry: fill, ltp: fill, sl: v.sl, tp: v.tp }])
      setPaper((s) => ({
        pending: s.pending.filter((o) => o.id !== row.id),
        meta: {
          ...s.meta,
          [row.id]: { ...metaFor(s.meta, row.id), source: row.source, openedAt: NOW, events: [...row.events, { at: NOW, kind: "fill", title: "Filled", detail: `Filled at ₹${num(fill)}.` }] },
        },
      }))
      toast.success("Order filled", { description: `${row.contract} at ₹${num(fill)}` })
    } else {
      setPaper((s) => ({ pending: s.pending.map((o) => (o.id === row.id ? { ...o, limit: v.limit ?? o.limit, sl: v.sl, tp: v.tp } : o)) }))
      toast.success("Order changed", { description: row.contract })
    }
    setDialog(null)
    return null
  }

  const confirm = (row: OrderRow) => {
    if (isLiveFeed() && row.status === "open") {
      // Closed by our backend at its own live price for the contract.
      closeOptionPosition(row.id)
        .then((r) => toast.success("Position closed", { description: `${row.contract} · P&L ₹${num(Number(r?.realized_pnl) || 0)}` }))
        .catch((e: Error) => toast.error("Not closed", { description: e.message }))
      setDialog(null)
      return
    }
    if (row.status === "open") {
      const p = positions.find((x) => x.id === row.id)
      if (p) {
        recordClose(p)
        setPositions((prev) => prev.filter((x) => x.id !== p.id))
      }
    } else {
      setPaper((s) => ({ pending: s.pending.map((o) => (o.id === row.id ? { ...o, status: "cancelled", note: "Cancelled by you." } : o)) }))
    }
    setDialog(null)
  }

  const count = (s: Status) => all.filter((r) => r.status === s).length
  const dialogs = (
    <>
      {dialog?.type === "edit" && <EditDialog key={dialog.row.id} row={dialog.row} onClose={() => setDialog(null)} onSave={(v) => save(dialog.row, v)} />}
      {dialog?.type === "close" && <ConfirmDialog row={dialog.row} onClose={() => setDialog(null)} onConfirm={() => confirm(dialog.row)} />}
      <TraceSheet target={trace} onClose={() => setTrace(null)} />
    </>
  )

  if (view === "positions") {
    return (
      <div className="flex min-h-0 flex-1 flex-col">
        <div className="ov-pane min-h-0 flex-1">
          {open.length ? (
            <DataTable label="Open positions" data={open} columns={orderColumns("positions", act)} />
          ) : (
            <p className="t-body py-10 text-center text-secondary-text">
              No open positions.{" "}
              <Button variant="link" size="sm" className="h-auto p-0 text-[var(--brand-highlight)]" onClick={onNewOrder}>
                Place a practice order
              </Button>{" "}
              or let auto-trade do it when a signal qualifies.
            </p>
          )}
        </div>
        <RiskLine positions={positions} />
        {dialogs}
      </div>
    )
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 pb-2">
        <FilterSelect<Filter>
          label="Status"
          prefix="Status"
          value={filter}
          onChange={setFilter}
          options={[
            { value: "all", label: `All ${all.length}` },
            { value: "pending", label: `Pending ${count("pending")}` },
            { value: "open", label: `Open ${count("open")}` },
            { value: "closed", label: `Closed ${count("closed")}` },
            { value: "cancelled", label: `Cancelled ${count("cancelled")}` },
          ]}
        />
        <span className="t-micro">Today's orders. Older trades are under Performance.</span>
      </div>
      <div className="ov-pane min-h-0 flex-1">
        <DataTable label="Order book" data={visible} columns={orderColumns("book", act)} empty="No orders in this group." />
      </div>
      {dialogs}
    </div>
  )
}
