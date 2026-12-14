import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet"
import { cn } from "@/lib/utils"
import { EXIT_LABELS, fmtDateTime, type TraceEvent, type Trade } from "./data"

export interface TraceTarget {
  title: string
  subtitle: string
  events: TraceEvent[]
}

const rs = (n: number) => `₹${n.toFixed(2)}`

/** Rebuild the story of a finished trade: signal → order → fill → stop moves → exit. */
export function traceFor(t: Trade): TraceEvent[] {
  const dir = t.side === "BUY" ? 1 : -1
  const events: TraceEvent[] = [
    t.source === "ALGO"
      ? { at: t.entryAt - 60_000, kind: "signal", title: "Signal confirmed", detail: `Match score ${t.score ?? 88}, confirmed twice in a row.` }
      : { at: t.entryAt - 20_000, kind: "order", title: "You placed the order", detail: "Manual paper order." },
    { at: t.entryAt, kind: "fill", title: "Filled", detail: `${t.side === "BUY" ? "Bought" : "Sold"} ${t.lots * t.lotSize} at ${rs(t.entry)}.` },
    { at: t.entryAt + 1_000, kind: "stop", title: "Stop-loss and target set", detail: `Stop-loss ${rs(t.sl)}, target ${rs(t.tp)}.` },
  ]
  if (t.trailing) {
    const moved = t.reason === "BREAKEVEN_HIT" ? t.entry : t.entry * (1 + dir * 0.03)
    events.push({
      at: t.entryAt + (t.exitAt - t.entryAt) / 2,
      kind: "stop",
      title: t.reason === "BREAKEVEN_HIT" ? "Stop moved to entry" : "Trailing stop moved up",
      detail: `Stop-loss now ${rs(moved)}.`,
    })
  }
  events.push({ at: t.exitAt, kind: "exit", title: `Closed: ${EXIT_LABELS[t.reason].label}`, detail: `${EXIT_LABELS[t.reason].help} Exit price ${rs(t.exit)}.` })
  return events
}

const dot: Record<TraceEvent["kind"], string> = {
  signal: "bg-[var(--brand-highlight)]",
  order: "bg-[var(--text-secondary)]",
  fill: "bg-up",
  stop: "bg-warn",
  exit: "bg-down",
}

export function TraceSheet({ target, onClose }: { target: TraceTarget | null; onClose: () => void }) {
  return (
    <Sheet open={!!target} onOpenChange={(o) => !o && onClose()}>
      <SheetContent className="z-[100] gap-0 data-[side=right]:w-full data-[side=right]:sm:max-w-[440px]">
        <SheetHeader className="border-b border-border">
          <SheetTitle className="t-h2 pr-8">{target?.title}</SheetTitle>
          <SheetDescription>{target?.subtitle}</SheetDescription>
        </SheetHeader>
        <div className="ui-scroll flex-1 overflow-y-auto p-4">
          {target?.events.length ? (
            <ol aria-label="What happened, oldest first">
              {target.events.map((e, i) => (
                <li key={i} className="relative border-l border-border pb-5 pl-5 last:border-transparent last:pb-0">
                  <span className={cn("absolute top-1 -left-[5px] size-[9px] rounded-full", dot[e.kind])} />
                  <p className="t-micro ui-mono">{fmtDateTime(e.at)}</p>
                  <p className="t-label mt-1">{e.title}</p>
                  <p className="t-body mt-0.5 text-[13px] text-secondary-text">{e.detail}</p>
                </li>
              ))}
            </ol>
          ) : (
            <p className="t-body py-8 text-center text-secondary-text">No steps were recorded for this order.</p>
          )}
        </div>
      </SheetContent>
    </Sheet>
  )
}
