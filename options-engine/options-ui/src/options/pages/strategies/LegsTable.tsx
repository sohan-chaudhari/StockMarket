import { useState } from "react"
import { Copy, Minus, Plus, RotateCcw, Trash2 } from "lucide-react"
import { Checkbox } from "@/components/ui/checkbox"
import { Input } from "@/components/ui/input"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { EXPIRIES } from "@/data/mock"
import { int, inr } from "@/lib/format"
import { cn } from "@/lib/utils"
import { useOptions } from "@/options/context"
import { reprice } from "./legOps"
import { atmOf, expiryOf, newLegId, quote, shortExpiry, strikeList, type BuilderLeg } from "./math"

/** Keeps what is being typed ("12.") while committing every valid number. */
function PriceInput({ value, onCommit, label }: { value: number; onCommit: (n: number) => void; label: string }) {
  const [text, setText] = useState<string | null>(null)
  return (
    <Input
      inputMode="decimal"
      aria-label={label}
      title="Price per unit"
      value={text ?? value.toFixed(2)}
      onChange={(e) => {
        setText(e.target.value)
        const n = Number(e.target.value)
        if (e.target.value.trim() && Number.isFinite(n) && n >= 0) onCommit(n)
      }}
      onBlur={() => setText(null)}
      className="ui-mono h-6 w-full rounded-[4px] px-1.5 text-right text-[12px]"
    />
  )
}

/** One aligned row per leg, like a broker order ticket, so every leg lines up column by column. */
export function LegsTable({ legs, onChange }: { legs: BuilderLeg[]; onChange: (l: BuilderLeg[]) => void }) {
  const { u, expiry } = useOptions()
  const atm = atmOf(u)
  const strikes = strikeList(u)

  const patch = (id: string, p: Partial<BuilderLeg>, price = false) =>
    onChange(legs.map((l) => (l.id !== id ? l : price ? reprice({ ...l, ...p }, u, expiry) : { ...l, ...p })))

  const duplicate = (i: number) => onChange([...legs.slice(0, i + 1), { ...legs[i], id: newLegId() }, ...legs.slice(i + 1)])

  if (legs.length === 0) {
    return <p className="t-body px-1 py-8 text-center text-secondary-text">No legs yet. Pick a strategy above, add a leg, or press B / S on a price in the option chain.</p>
  }

  const GRID = "grid grid-cols-[16px_34px_minmax(58px,1fr)_28px_56px_50px_56px_34px] items-center gap-[3px]"
  const sel = "ui-mono h-6 w-full rounded-[4px] px-1.5 text-[12px] [&_svg]:size-3"

  return (
    <div role="table" aria-label="Strategy legs" className="text-[12px]">
      <div role="row" className={cn(GRID, "sticky top-0 z-[1] h-6 border-b border-border bg-background text-[10px] text-secondary-text")}>
        <span />
        <span>Side</span>
        <span>Strike</span>
        <span>Type</span>
        <span>Expiry</span>
        <span className="text-center">Lots</span>
        <span className="text-right">Price</span>
        <span />
      </div>
      {legs.map((l, i) => {
        const exp = expiryOf(l, expiry)
        const market = quote(u, exp, l.strike, l.type)
        const name = `leg ${i + 1}`
        const edited = Math.abs(l.price - market) > 0.001
        return (
          <div role="row" key={l.id} className={cn(GRID, "group/leg h-8 border-b border-border/60", l.off && "opacity-50")}>
            <Checkbox checked={!l.off} onCheckedChange={(v) => patch(l.id, { off: v !== true })} aria-label={`Include ${name}`} className="size-3.5" />
            <button
              type="button"
              className={cn("h-6 rounded-[4px] text-[11px] font-semibold", l.side === "BUY" ? "bg-up-soft text-up" : "bg-down-soft text-down")}
              onClick={() => patch(l.id, { side: l.side === "BUY" ? "SELL" : "BUY" })}
              aria-label={`${name}: ${l.side === "BUY" ? "buying, switch to sell" : "selling, switch to buy"}`}
              title="Click to switch buy / sell"
            >
              {l.side === "BUY" ? "Buy" : "Sell"}
            </button>
            <Select value={String(l.strike)} onValueChange={(v) => patch(l.id, { strike: Number(v) }, true)}>
              <SelectTrigger size="sm" className={sel} aria-label={`Strike of ${name}`}>
                <SelectValue placeholder={int(l.strike)} />
              </SelectTrigger>
              <SelectContent className="max-h-72">
                {strikes.map((s) => (
                  <SelectItem key={s} value={String(s)} className="ui-mono">
                    {int(s)}
                    {s === atm ? " · ATM" : ""}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <button
              type="button"
              className={cn("ui-mono h-6 rounded-[4px] border border-[var(--border-strong)] text-[11px] font-semibold", l.type === "CE" ? "text-[var(--oi-call)]" : "text-[var(--oi-put)]")}
              onClick={() => patch(l.id, { type: l.type === "CE" ? "PE" : "CE" }, true)}
              aria-label={`${name}: ${l.type === "CE" ? "call, switch to put" : "put, switch to call"}`}
              title="Click to switch call / put"
            >
              {l.type}
            </button>
            <Select value={exp.id} onValueChange={(v) => patch(l.id, { expiryId: v }, true)}>
              <SelectTrigger size="sm" className={sel} aria-label={`Expiry of ${name}`}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent className="max-h-72">
                {EXPIRIES.map((e) => (
                  <SelectItem key={e.id} value={e.id} className="ui-mono">
                    {shortExpiry(e)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <span className="flex h-6 items-center justify-between rounded-[4px] border border-[var(--border-strong)]" title="Lots">
              <button type="button" aria-label={`Fewer lots on ${name}`} disabled={l.lots <= 1} onClick={() => patch(l.id, { lots: l.lots - 1 })} className="grid h-full w-4 place-items-center text-secondary-text hover:text-foreground disabled:opacity-30">
                <Minus className="size-3" />
              </button>
              <span className="ui-mono">{l.lots}</span>
              <button type="button" aria-label={`More lots on ${name}`} onClick={() => patch(l.id, { lots: l.lots + 1 })} className="grid h-full w-4 place-items-center text-secondary-text hover:text-foreground">
                <Plus className="size-3" />
              </button>
            </span>
            <span className="relative" title={`${inr(l.price * l.lots * u.lotSize, 0)} for ${l.lots} lot${l.lots > 1 ? "s" : ""}${edited ? ` · market ${market.toFixed(2)}` : ""}`}>
              <PriceInput value={l.price} onCommit={(price) => patch(l.id, { price })} label={`Price of ${name}`} />
              {edited && (
                <button
                  type="button"
                  aria-label={`Reset ${name} to market price ${market.toFixed(2)}`}
                  onClick={() => patch(l.id, { price: market })}
                  className="absolute -top-1 -left-1 grid size-3.5 place-items-center rounded-full bg-[var(--status-warning)] text-[var(--text-inverse)]"
                >
                  <RotateCcw className="size-2.5" />
                </button>
              )}
            </span>
            <span className="flex justify-end opacity-60 group-hover/leg:opacity-100 focus-within:opacity-100 [@media(hover:none)]:opacity-100">
              <button type="button" aria-label={`Duplicate ${name}`} title="Duplicate" onClick={() => duplicate(i)} className="grid size-[18px] place-items-center text-secondary-text hover:text-foreground">
                <Copy className="size-3" />
              </button>
              <button type="button" aria-label={`Delete ${name}`} title="Delete" onClick={() => onChange(legs.filter((x) => x.id !== l.id))} className="grid size-[18px] place-items-center text-secondary-text hover:text-down">
                <Trash2 className="size-3" />
              </button>
            </span>
          </div>
        )
      })}
    </div>
  )
}
