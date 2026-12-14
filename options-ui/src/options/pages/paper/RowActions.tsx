import { History, Pencil, Trash2, X } from "lucide-react"
import { Button } from "@/components/ui/button"
import type { OrderRow } from "./rows"

export type RowAction = "trace" | "edit" | "close"

/** Trace for every order; change / close / cancel while it is still live. */
export function RowActions({ row, onAction }: { row: OrderRow; onAction: (a: RowAction, row: OrderRow) => void }) {
  const live = row.status === "open" || row.status === "pending"
  const name = row.contract
  return (
    <div className="flex justify-end gap-1">
      <Button variant="ghost" size="icon-sm" aria-label={`Trade history of ${name}`} title="Trade history, step by step" onClick={() => onAction("trace", row)}>
        <History />
      </Button>
      {live && (
        <>
          <Button variant="ghost" size="icon-sm" aria-label={`Edit stop-loss and target of ${name}`} title="Edit stop-loss and target" onClick={() => onAction("edit", row)}>
            <Pencil />
          </Button>
          <Button
            variant="ghost"
            size="icon-sm"
            className="text-down hover:text-down"
            aria-label={row.status === "open" ? `Close ${name}` : `Cancel order ${name}`}
            title={row.status === "open" ? "Close position" : "Cancel order"}
            onClick={() => onAction("close", row)}
          >
            {row.status === "open" ? <X /> : <Trash2 />}
          </Button>
        </>
      )}
    </div>
  )
}
