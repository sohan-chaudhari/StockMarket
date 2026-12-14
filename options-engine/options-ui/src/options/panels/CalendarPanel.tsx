import { useMemo, useState } from "react"
import { Calendar } from "@/components/ui/calendar"
import { Signal } from "@/components/tv/layout"
import { EXPIRIES } from "@/data/mock"
import { cn } from "@/lib/utils"
import { useOptions } from "../context"
import { HOLIDAYS } from "../shared/rules"

const d = (iso: string) => new Date(`${iso}T00:00:00`)

const EVENTS: { date: string; title: string; kind: "holiday" | "event" }[] = [
  { date: "2026-12-11", title: "India CPI inflation data", kind: "event" },
  { date: "2026-12-16", title: "US Federal Reserve rate decision", kind: "event" },
  ...HOLIDAYS.map((h) => ({ ...h, kind: "holiday" as const })),
]

const fmt = (date: Date) => date.toLocaleDateString("en-IN", { weekday: "short", day: "numeric", month: "short" })
const TODAY = d("2026-12-10")
const daysTo = (iso: string) => Math.round((d(iso).getTime() - TODAY.getTime()) / 86_400_000)

/** Right-strip calendar: expiry dates, market holidays and events that move option prices. */
export function CalendarPanel() {
  const { u, expiry, setExpiryId } = useOptions()
  const [picked, setPicked] = useState<Date | undefined>(d(expiry.id))
  // A different index or expiry moves the highlight to that expiry.
  const view = `${u.symbol}|${expiry.id}`
  const [seen, setSeen] = useState(view)
  if (seen !== view) {
    setSeen(view)
    setPicked(d(expiry.id))
  }
  const modifiers = useMemo(
    () => ({
      weekly: EXPIRIES.filter((e) => e.kind === "Weekly").map((e) => d(e.id)),
      monthly: EXPIRIES.filter((e) => e.kind === "Monthly").map((e) => d(e.id)),
      holiday: EVENTS.filter((e) => e.kind === "holiday").map((e) => d(e.date)),
    }),
    [],
  )
  const upcoming = useMemo(
    () =>
      [
        ...EXPIRIES.map((e) => ({ date: e.id, title: `${e.kind} expiry`, kind: "expiry" as const })),
        ...EVENTS,
      ].sort((a, b) => a.date.localeCompare(b.date)),
    [],
  )

  const pick = (date: Date | undefined) => {
    setPicked(date)
    const hit = date && EXPIRIES.find((e) => d(e.id).getTime() === date.getTime())
    if (hit) setExpiryId(hit.id)
  }

  return (
    <div className="flex flex-col">
      <Calendar
        key={view}
        mode="single"
        selected={picked}
        onSelect={pick}
        defaultMonth={picked}
        today={TODAY}
        modifiers={modifiers}
        modifiersClassNames={{
          weekly: "underline decoration-2 underline-offset-4 decoration-[var(--brand-highlight)]",
          monthly: "underline decoration-2 underline-offset-4 decoration-[var(--status-warning)]",
          holiday: "text-down",
        }}
        className="w-full bg-transparent p-0 [--cell-size:42px]"
      />
      <div className="mt-3 flex flex-wrap gap-4 border-b border-border pb-3">
        <span className="t-micro flex items-center gap-1.5">
          <i className="h-0.5 w-3 bg-[var(--brand-highlight)]" /> Weekly expiry
        </span>
        <span className="t-micro flex items-center gap-1.5">
          <i className="h-0.5 w-3 bg-[var(--status-warning)]" /> Monthly expiry
        </span>
        <span className="t-micro flex items-center gap-1.5">
          <i className="size-1.5 rounded-full bg-[var(--market-red)]" /> Holiday
        </span>
      </div>
      <h3 className="t-h3 mt-4">Coming up</h3>
      <ul className="mt-2">
        {upcoming.map((e) => {
          const isExpiry = e.kind === "expiry"
          const active = isExpiry && e.date === expiry.id
          const row = (
            <>
              <span className="ui-mono w-[84px] shrink-0 text-[12px] text-secondary-text">{fmt(d(e.date))}</span>
              <span className="t-label flex-1 text-left">{e.title}</span>
              {e.kind === "holiday" && <Signal tone="down">Closed</Signal>}
              {e.kind === "event" && <Signal tone="watch">Big event</Signal>}
              <span className="ui-mono w-8 text-right text-[11px] text-secondary-text">{daysTo(e.date)}d</span>
            </>
          )
          return (
            <li key={e.date + e.title} className="border-b border-border">
              {isExpiry ? (
                <button type="button" onClick={() => pick(d(e.date))} aria-pressed={active} className={cn("flex h-10 w-full items-center gap-2 px-1 hover:bg-[var(--row-hover)]", active && "bg-brand-soft")}>
                  {row}
                </button>
              ) : (
                <div className="flex min-h-10 items-center gap-2 px-1 py-1">{row}</div>
              )}
            </li>
          )
        })}
      </ul>
    </div>
  )
}
