import { useState } from "react"
import { toast } from "sonner"
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { num, signedInr, toneClass } from "@/lib/format"
import { cn } from "@/lib/utils"
import { levelsError } from "@/options/shared/orders"
import type { OrderRow } from "./rows"

export interface Levels {
  sl: number // 0 = none
  tp: number
  limit: number | null
}

/** Change stop-loss and target (and the limit price of an unfilled order). */
export function EditDialog({ row, onClose, onSave }: { row: OrderRow; onClose: () => void; onSave: (v: Levels) => string | null }) {
  const pending = row.status === "pending"
  const [sl, setSl] = useState(row.sl > 0 ? String(row.sl) : "")
  const [tp, setTp] = useState(row.tp > 0 ? String(row.tp) : "")
  const [limit, setLimit] = useState(row.limit ? String(row.limit) : "")
  const [error, setError] = useState("")

  const save = () => {
    const s = sl.trim() ? Number(sl) : 0
    const t = tp.trim() ? Number(tp) : 0
    const l = pending ? Number(limit) : null
    if (l !== null && !(l > 0)) return setError("Enter a limit price above 0.")
    // A limit at or above the market fills at the market price, so check the levels against that.
    const ref = l === null ? (row.last ?? 0) : Math.min(l, row.last ?? l)
    const problem = levelsError(row.side, ref, s, t) ?? onSave({ sl: s, tp: t, limit: l })
    if (problem) setError(problem)
  }

  const field = (id: string, label: string, value: string, set: (v: string) => void) => (
    <label className="flex flex-col gap-1.5" htmlFor={id}>
      <span className="t-label">{label}</span>
      <Input
        id={id}
        className="ui-mono"
        inputMode="decimal"
        placeholder="Required"
        aria-invalid={!!error}
        value={value}
        onChange={(e) => {
          set(e.target.value)
          setError("")
        }}
      />
    </label>
  )

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="z-[100] sm:max-w-[420px]">
        <form
          className="contents"
          onSubmit={(e) => {
            e.preventDefault()
            save()
          }}
        >
          <DialogHeader>
            <DialogTitle className="t-h2">{pending ? "Change order" : "Stop-loss and target"}</DialogTitle>
            <DialogDescription>
              {row.contract} · current price <span className="ui-mono">{num(row.last ?? 0)}</span>. The trade closes by itself when the price reaches either level, so both are needed.
            </DialogDescription>
          </DialogHeader>
          <div className="grid grid-cols-2 gap-3">
            {pending && <div className="col-span-2">{field("edit-limit", "Limit price ₹", limit, setLimit)}</div>}
            {field("edit-sl", "Stop-loss ₹", sl, setSl)}
            {field("edit-tp", "Target ₹", tp, setTp)}
          </div>
          {error && (
            <p role="alert" className="t-micro ui-text-red">
              {error}
            </p>
          )}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit">Save</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

/** Confirm closing a position or cancelling an unfilled order. */
export function ConfirmDialog({ row, onClose, onConfirm }: { row: OrderRow; onClose: () => void; onConfirm: () => void }) {
  const open = row.status === "open"
  return (
    <AlertDialog open onOpenChange={(o) => !o && onClose()}>
      <AlertDialogContent className="z-[100]">
        <AlertDialogHeader>
          <AlertDialogTitle className="t-h2">{open ? "Close this position?" : "Cancel this order?"}</AlertDialogTitle>
          <AlertDialogDescription>
            {open ? (
              <>
                {row.contract} at the current price <span className="ui-mono">{num(row.last ?? 0)}</span>. You will book{" "}
                <span className={cn("ui-mono", toneClass(row.pnl ?? 0))}>{signedInr(row.pnl ?? 0, 0)}</span>.
              </>
            ) : (
              <>
                {row.contract}, limit <span className="ui-mono">{num(row.limit ?? 0)}</span>. It has not filled, so no money changes hands.
              </>
            )}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Keep it</AlertDialogCancel>
          <AlertDialogAction
            variant="destructive"
            onClick={() => {
              onConfirm()
              toast.success(open ? "Position closed" : "Order cancelled", { description: row.contract })
            }}
          >
            {open ? "Close position" : "Cancel order"}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}
