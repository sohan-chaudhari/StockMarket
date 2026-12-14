import { isLiveFeed } from "@/data/live"
import { placeOptionOrder, portfolioSignedIn } from "@/data/portfolio"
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
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import type { Position } from "@/data/mock"
import { int, inr, num } from "@/lib/format"
import { cn } from "@/lib/utils"
import { useOptions } from "@/options/context"
import { account } from "../paper/derive"
import { usePaper } from "../paper/store"
import { expiryOf, quote, shortExpiry, type Analysis, type BuilderLeg } from "./math"
import { saveDraft, setBuilderName, useBuilderName, useDrafts } from "./store"

function SaveForm({ legs, onDone }: { legs: BuilderLeg[]; onDone: () => void }) {
  const { u, expiry, go } = useOptions()
  const drafts = useDrafts()
  const [name, setName] = useState(useBuilderName() || `${u.symbol} strategy`)
  const trimmed = name.trim()
  const exists = drafts.some((d) => d.symbol === u.symbol && d.name === trimmed)

  return (
    <form
      className="flex flex-col gap-3"
      onSubmit={(e) => {
        e.preventDefault()
        if (!trimmed) return
        saveDraft({ name: trimmed, symbol: u.symbol, expiryId: expiry.id, legs })
        setBuilderName(trimmed)
        onDone()
        toast.success(exists ? "Draft updated" : "Draft saved", { description: trimmed, action: { label: "My Drafts", onClick: () => go("strategies", "drafts") } })
      }}
    >
      <label className="t-micro flex flex-col gap-1.5">
        Strategy name
        <Input autoFocus value={name} maxLength={60} onChange={(e) => setName(e.target.value)} className="text-foreground" />
      </label>
      {exists && <p className="t-micro">A draft with this name exists and will be updated.</p>}
      <Button type="submit" disabled={!trimmed}>
        {exists ? "Update draft" : "Save draft"}
      </Button>
    </form>
  )
}

export function SaveDraft({ legs }: { legs: BuilderLeg[] }) {
  const [open, setOpen] = useState(false)
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button variant="outline" size="sm">
          Save draft
        </Button>
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle className="t-h2">Save draft</DialogTitle>
          <DialogDescription>Kept on this device, with all {legs.length} legs.</DialogDescription>
        </DialogHeader>
        <SaveForm legs={legs} onDone={() => setOpen(false)} />
      </DialogContent>
    </Dialog>
  )
}

let paperSeq = 0

/** Sends every switched-on leg to paper positions after a confirmation. */
export function PaperTrade({ legs, analysis }: { legs: BuilderLeg[]; analysis: Analysis }) {
  const { u, expiry, positions, setPositions, go } = useOptions()
  const { closed } = usePaper()
  // Same money and duplicate checks as a single order; the open-position limit is an auto-trade rule, so a multi-leg trade is not cut off by it.
  const available = account(positions, closed).available
  const held = legs.map((l) => `${u.symbol} ${shortExpiry(expiryOf(l, expiry))} ${l.strike} ${l.type}`).find((c) => positions.some((p) => p.contract === c))
  const live = isLiveFeed()
  const blocked = live
    ? portfolioSignedIn() !== true
      ? "Sign in to paper trade. Trades go into your LEVERAGE portfolio."
      : null
    : u.symbol !== "NIFTY"
      ? "Paper trading is NIFTY only for now."
      : held
        ? `You already hold ${held}. Close it first.`
        : analysis.margin > available
          ? `This needs about ${inr(analysis.margin, 0)} but only ${inr(available, 0)} is available.`
          : null

  const place = () => {
    if (live) {
      // Each leg goes into our portfolio as its own position, one after another, filled
      // by the backend at its own live price. A failed leg is reported; the others stand.
      void (async () => {
        let ok = 0
        const failed: string[] = []
        for (const l of legs) {
          const exp = expiryOf(l, expiry)
          const name = `${u.symbol} ${shortExpiry(exp)} ${l.strike} ${l.type}`
          try {
            await placeOptionOrder({ underlying: u.symbol, expiryIso: exp.id, strike: l.strike, type: l.type, side: l.side, lots: l.lots, lotSize: u.lotSize, previewPrice: l.price })
            ok++
          } catch (e) {
            failed.push(`${name}: ${(e as Error).message}`)
          }
        }
        if (ok) toast.success("Paper trade placed", { description: `${ok} position${ok > 1 ? "s" : ""} on ${u.symbol} · in your portfolio`, action: { label: "View", onClick: () => go("paper") } })
        if (failed.length) toast.error(`${failed.length} leg${failed.length > 1 ? "s" : ""} not placed`, { description: failed.join(" · ") })
      })()
      return
    }
    const added: Position[] = legs.map((l) => {
      const exp = expiryOf(l, expiry)
      const buy = l.side === "BUY"
      return {
        id: `paper-${++paperSeq}`,
        contract: `${u.symbol} ${shortExpiry(exp)} ${l.strike} ${l.type}`,
        side: l.side,
        lots: l.lots,
        lotSize: u.lotSize,
        entry: l.price,
        ltp: quote(u, exp, l.strike, l.type),
        sl: l.price * (buy ? 0.8 : 1.3),
        tp: l.price * (buy ? 1.35 : 0.6),
      }
    })
    setPositions((p) => [...p, ...added])
    toast.success("Paper trade placed", {
      description: `${added.length} position${added.length > 1 ? "s" : ""} on ${u.symbol}`,
      action: { label: "View", onClick: () => go("paper") },
    })
  }

  return (
    <AlertDialog>
      <AlertDialogTrigger asChild>
        <Button size="sm" disabled={legs.length === 0}>
          Paper trade {legs.length > 1 ? "all legs" : ""}
        </Button>
      </AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle className="t-h2">Place paper trade?</AlertDialogTitle>
          <AlertDialogDescription>
            Simulated money only. Each leg gets a default stop-loss and target you can change in Paper Trading.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <ul className="ui-mono ui-scroll max-h-52 overflow-y-auto border-t border-border text-[13px]">
          {legs.map((l) => (
            <li key={l.id} className="flex justify-between gap-3 border-b border-border py-2">
              <span className={cn(l.side === "BUY" ? "text-up" : "text-down")}>
                {l.side === "BUY" ? "Buy" : "Sell"} {l.lots} × {int(l.strike)} {l.type} · {shortExpiry(expiryOf(l, expiry))}
              </span>
              <span>₹{num(l.price)}</span>
            </li>
          ))}
        </ul>
        <p className="t-micro">
          Margin needed (est.) <span className="ui-mono text-foreground">{inr(analysis.margin, 0)}</span>
        </p>
        {blocked && (
          <p role="alert" className="t-label text-down">
            {blocked}
          </p>
        )}
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          <AlertDialogAction onClick={place} disabled={!!blocked}>
            Place paper trade
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}
