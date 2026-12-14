import type { ColumnDef } from "@tanstack/react-table"
import { Signal } from "@/components/tv/layout"
import { num, pct, signedInr, toneClass } from "@/lib/format"
import { cn } from "@/lib/utils"
import { fmtDateTime, fmtTime } from "./data"
import type { OrderRow, Status } from "./rows"
import { RowActions, type RowAction } from "./RowActions"

const STATUS: Record<Status, { label: string; tone?: "up" | "down" | "watch" }> = {
  pending: { label: "Pending", tone: "watch" },
  open: { label: "Open", tone: "up" },
  closed: { label: "Closed" },
  cancelled: { label: "Cancelled", tone: "down" },
}

const price = (n: number | null) => (n ? num(n) : "—")

/** One line per order. `positions` = open trades; `book` = every order with its status and time. */
export function orderColumns(view: "positions" | "book", onAction: (a: RowAction, row: OrderRow) => void): ColumnDef<OrderRow>[] {
  const book = view === "book"
  const columns: (ColumnDef<OrderRow> | false)[] = [
    {
      id: "contract",
      header: "Contract",
      accessorKey: "contract",
      meta: { align: "left" },
      cell: ({ row: { original: r } }) => (
        <span className="t-label" title={fmtDateTime(r.at)}>
          {r.contract}
        </span>
      ),
    },
    {
      id: "by",
      header: "Placed by",
      accessorKey: "source",
      meta: { align: "left" },
      cell: ({ row: { original: r } }) => <span className="t-micro font-normal">{r.source === "ALGO" ? "Auto" : "Manual"}</span>,
    },
    book
      ? {
          id: "status",
          header: "Status",
          accessorKey: "status",
          meta: { align: "left" },
          cell: ({ row: { original: r } }) => (
            <span className="inline-flex items-baseline gap-2">
              <Signal tone={STATUS[r.status].tone}>{STATUS[r.status].label}</Signal>
              {r.status === "closed" && <span className="t-micro font-normal">{r.note}</span>}
            </span>
          ),
        }
      : {
          id: "side",
          header: "Side",
          accessorKey: "side",
          meta: { align: "left" },
          cell: ({ row: { original: r } }) => <Signal tone={r.side === "BUY" ? "up" : "down"}>{r.side === "BUY" ? "Bought" : "Sold"}</Signal>,
        },
    {
      id: "lots",
      header: "Lots (qty)",
      accessorKey: "lots",
      cell: ({ row: { original: r } }) => (
        <span className="ui-mono">
          {r.lots} <span className="text-secondary-text">({r.lots * r.lotSize})</span>
        </span>
      ),
    },
    {
      id: "entry",
      header: book ? "Entry / limit" : "Entry",
      accessorFn: (r) => r.entry ?? r.limit,
      cell: ({ row: { original: r } }) => (
        <span className="ui-mono text-secondary-text">
          {r.entry == null && <span className="t-micro mr-1">limit</span>}
          {price(r.entry ?? r.limit)}
        </span>
      ),
    },
    {
      id: "last",
      header: book ? "Now / exit" : "Price now",
      accessorKey: "last",
      cell: ({ row: { original: r } }) => <span className="ui-mono">{price(r.last)}</span>,
    },
    {
      id: "sl",
      header: "Stop-loss",
      accessorKey: "sl",
      cell: ({ row: { original: r } }) => (
        <span className={cn("ui-mono", r.trailing ? "text-warn" : r.sl > 0 && "ui-text-red")}>
          {r.trailing && <span className="t-micro mr-1 text-warn">Trail</span>}
          {price(r.sl)}
        </span>
      ),
    },
    {
      id: "tp",
      header: "Target",
      accessorKey: "tp",
      cell: ({ row: { original: r } }) => <span className={cn("ui-mono", r.tp > 0 && "ui-text-green")}>{price(r.tp)}</span>,
    },
    {
      id: "pnl",
      header: "P&L",
      accessorFn: (r) => r.pnl ?? 0,
      cell: ({ row: { original: r } }) =>
        r.pnl == null ? (
          <span className="ui-mono text-secondary-text">—</span>
        ) : (
          <span className={cn("ui-mono font-semibold", toneClass(r.pnl))}>
            {signedInr(r.pnl, 0)} <span className="text-[11px] font-normal">{pct(r.pnlPct ?? 0, 1)}</span>
          </span>
        ),
    },
    book && {
      id: "when",
      header: "Time",
      accessorKey: "at",
      cell: ({ row: { original: r } }) => <span className="ui-mono text-secondary-text">{fmtTime(r.at)}</span>,
    },
    {
      id: "actions",
      header: () => <span className="sr-only">Actions</span>,
      enableSorting: false,
      cell: ({ row: { original: r } }) => <RowActions row={r} onAction={onAction} />,
    },
  ]
  return columns.filter((c): c is ColumnDef<OrderRow> => !!c)
}
