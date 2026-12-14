import { useState } from "react"
import { ChevronDown, ChevronRight, Copy, Pencil, Trash2 } from "lucide-react"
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
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog"
import { Stats } from "@/components/tv/layout"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { EXPIRIES, UNDERLYINGS } from "@/data/mock"
import { int, inr, num } from "@/lib/format"
import { cn } from "@/lib/utils"
import { LegChips } from "./LegChips"
import { analyze, expiryOf, shortExpiry } from "./math"
import { deleteDraft, duplicateDraft, renameDraft, useLoadIntoBuilder, type Draft } from "./store"

function Rename({ draft }: { draft: Draft }) {
  const [open, setOpen] = useState(false)
  const [name, setName] = useState(draft.name)
  return (
    <Dialog
      open={open}
      onOpenChange={(v) => {
        setOpen(v)
        if (v) setName(draft.name)
      }}
    >
      <DialogTrigger asChild>
        <Button variant="ghost" size="icon-sm" aria-label={`Rename ${draft.name}`} title="Rename">
          <Pencil />
        </Button>
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle className="t-h2">Rename draft</DialogTitle>
          <DialogDescription>Pick a name you will recognise later.</DialogDescription>
        </DialogHeader>
        <form
          className="flex gap-2"
          onSubmit={(e) => {
            e.preventDefault()
            if (!name.trim()) return
            renameDraft(draft.id, name.trim())
            setOpen(false)
          }}
        >
          <Input autoFocus aria-label="Draft name" value={name} maxLength={60} onChange={(e) => setName(e.target.value)} />
          <Button type="submit" disabled={!name.trim()}>
            Rename
          </Button>
        </form>
      </DialogContent>
    </Dialog>
  )
}

export function DraftRow({ draft }: { draft: Draft }) {
  const load = useLoadIntoBuilder()
  const [expanded, setExpanded] = useState(false)
  const u = UNDERLYINGS.find((x) => x.symbol === draft.symbol)!
  const expiry = EXPIRIES.find((e) => e.id === draft.expiryId)!
  const active = draft.legs.filter((l) => !l.off)
  const a = analyze(active, u, expiry)
  const money = (v: number | null) => (v === null ? "Unlimited" : inr(v, 0))

  return (
    <li className="border-b border-border py-3">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <button type="button" aria-expanded={expanded} onClick={() => setExpanded((v) => !v)} className="t-h3 flex items-center gap-1.5 text-left">
            {expanded ? <ChevronDown className="size-4 text-secondary-text" /> : <ChevronRight className="size-4 text-secondary-text" />}
            <span className="break-all">{draft.name}</span>
          </button>
          <p className="t-micro mt-1 font-normal">
            {draft.symbol} · expiry {shortExpiry(expiry)} · saved {draft.savedOn}
          </p>
          <div className="mt-2">
            <LegChips legs={draft.legs} baseExpiryId={draft.expiryId} />
          </div>
        </div>
        <div className="flex items-center gap-1">
          <Button size="sm" onClick={() => load(draft)}>
            Open in builder
          </Button>
          <Rename draft={draft} />
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={`Duplicate ${draft.name}`}
            title="Duplicate"
            onClick={() => {
              duplicateDraft(draft.id)
              toast.success("Draft duplicated")
            }}
          >
            <Copy />
          </Button>
          <AlertDialog>
            <AlertDialogTrigger asChild>
              <Button variant="ghost" size="icon-sm" aria-label={`Delete ${draft.name}`} title="Delete">
                <Trash2 />
              </Button>
            </AlertDialogTrigger>
            <AlertDialogContent>
              <AlertDialogHeader>
                <AlertDialogTitle className="t-h2">Delete this draft?</AlertDialogTitle>
                <AlertDialogDescription>“{draft.name}” will be removed from this device. This cannot be undone.</AlertDialogDescription>
              </AlertDialogHeader>
              <AlertDialogFooter>
                <AlertDialogCancel>Cancel</AlertDialogCancel>
                <AlertDialogAction
                  variant="destructive"
                  onClick={() => {
                    deleteDraft(draft.id)
                    toast.success("Draft deleted")
                  }}
                >
                  Delete
                </AlertDialogAction>
              </AlertDialogFooter>
            </AlertDialogContent>
          </AlertDialog>
        </div>
      </div>

      <Stats
        className="mt-3"
        items={[
          { label: "Max profit", value: money(a.maxProfit), tone: "up" },
          { label: "Max loss", value: money(a.maxLoss), tone: "down" },
          { label: "Breakeven", value: a.breakevens.length ? a.breakevens.map((b) => int(b)).join(" · ") : "—" },
          { label: "Margin (est.)", value: inr(a.margin, 0) },
        ]}
      />

      {expanded && (
        <div className="ui-scroll mt-2 overflow-x-auto">
          <table className="ui-mono w-full min-w-[420px] text-[13px]" aria-label={`Legs of ${draft.name}`}>
            <thead>
              <tr className="t-micro h-7 border-b border-border text-right">
                <th className="text-left font-medium">Action</th>
                <th className="font-medium">Strike</th>
                <th className="font-medium">Type</th>
                <th className="font-medium">Expiry</th>
                <th className="font-medium">Lots</th>
                <th className="font-medium">Price</th>
              </tr>
            </thead>
            <tbody>
              {draft.legs.map((l) => (
                <tr key={l.id} className={cn("h-8 border-b border-border text-right", l.off && "opacity-40")}>
                  <td className={cn("text-left", l.side === "BUY" ? "text-up" : "text-down")}>
                    {l.side === "BUY" ? "Buy" : "Sell"}
                    {l.off ? " (off)" : ""}
                  </td>
                  <td>{int(l.strike)}</td>
                  <td>{l.type}</td>
                  <td>{shortExpiry(expiryOf(l, expiry))}</td>
                  <td>{l.lots}</td>
                  <td>{num(l.price)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </li>
  )
}
