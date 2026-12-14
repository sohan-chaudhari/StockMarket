import type { ReactNode } from "react"
import { Signal } from "@/components/tv/layout"
import { Button } from "@/components/ui/button"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import type { OptType } from "@/data/mock"
import { int, num, oiShort } from "@/lib/format"
import { cn } from "@/lib/utils"

export type Tone = "up" | "down" | "watch"

export const signedOi = (n: number) => `${n > 0 ? "+" : n < 0 ? "-" : ""}${oiShort(Math.abs(n))}`
/** A raw rupee amount shown in crore. */
export const rupeeCr = (v: number, digits = 1) => `${v < 0 ? "-" : "+"}₹${num(Math.abs(v) / 1e7, digits)} Cr`
/** A value that is already in crore (FII / DII data). */
export const signedCr = (v: number) => `${v < 0 ? "-" : "+"}₹${int(Math.abs(v))} Cr`
export const sum = (a: number[]) => a.reduce((s, x) => s + x, 0)
export const istTime = (t: number) =>
  new Date(t * 1000).toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit", hour12: false, timeZone: "Asia/Kolkata" })
export const sideName = (s: OptType) => (s === "CE" ? "Call" : "Put")

/* ---------------- build-up (OI change × premium change) ---------------- */

export type Build = "LB" | "SB" | "SC" | "LU" | "NONE"

export function classify(oiChg: number, priceChg: number): Build {
  if (oiChg > 0 && priceChg > 0) return "LB"
  if (oiChg > 0 && priceChg < 0) return "SB"
  if (oiChg < 0 && priceChg > 0) return "SC"
  if (oiChg < 0 && priceChg < 0) return "LU"
  return "NONE"
}

export const BUILD: Record<Build, { label: string; rule: string; meaning: string }> = {
  LB: { label: "Long build-up", rule: "OI up · price up", meaning: "New buyers are coming in." },
  SB: { label: "Short build-up", rule: "OI up · price down", meaning: "New sellers (writers) are coming in." },
  SC: { label: "Short covering", rule: "OI down · price up", meaning: "Sellers are buying back and exiting." },
  LU: { label: "Long unwinding", rule: "OI down · price down", meaning: "Buyers are selling out and exiting." },
  NONE: { label: "No change", rule: "Flat", meaning: "Nothing new." },
}

/** What an option's build-up says about the index. Puts read the opposite way to calls. */
export function buildDirection(code: Build, side: OptType): Tone {
  if (code === "NONE") return "watch"
  const bullishForOption = code === "LB" || code === "SC"
  return bullishForOption === (side === "CE") ? "up" : "down"
}

export function Direction({ tone }: { tone: Tone }) {
  return <Signal tone={tone}>{tone === "up" ? "Bullish" : tone === "down" ? "Bearish" : "Neutral"}</Signal>
}

/* ---------------- layout bits (one screen per tab) ---------------- */

/** Toolbar: the page's own tabs and this view's filters share one line. */
export function Toolbar({ children }: { children: ReactNode }) {
  return <div className="flex min-h-11 shrink-0 flex-wrap items-center gap-x-3 gap-y-1.5 border-b border-border py-1.5">{children}</div>
}

/** "Why?" pop-up for everything beyond the one-line answer. */
export function WhyPopover({ children, label = "Why?" }: { children: ReactNode; label?: string }) {
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button type="button" variant="ghost" size="sm" className="t-label shrink-0 text-secondary-text">
          {label}
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="z-[100] w-[min(380px,90vw)] gap-3 p-3 text-[13px]">
        {children}
      </PopoverContent>
    </Popover>
  )
}

/** A button that opens detail (a table, a breakdown) in a pop-up, so the view stays one screen. */
export function DetailPopover({ label, children, width = "w-[min(460px,92vw)]" }: { label: ReactNode; children: ReactNode; width?: string }) {
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button type="button" variant="outline" size="sm" className="t-label !bg-transparent">
          {label}
        </Button>
      </PopoverTrigger>
      <PopoverContent align="start" className={cn("z-[100] gap-3 p-3 text-[13px]", width)}>
        {children}
      </PopoverContent>
    </Popover>
  )
}

/** Plain-words points, shown inside a WhyPopover. */
export function WhyList({ items }: { items: { title: string; text: ReactNode }[] }) {
  return (
    <dl className="grid gap-3">
      {items.map((p) => (
        <div key={p.title}>
          <dt className="t-micro">{p.title}</dt>
          <dd className="t-body mt-0.5 text-secondary-text">{p.text}</dd>
        </div>
      ))}
    </dl>
  )
}

/** The one-line answer at the top of a view. Detail lives behind "Why?". */
export function Answer({ tone, label, text, why }: { tone: Tone; label: ReactNode; text: ReactNode; why?: ReactNode }) {
  return (
    <div className="flex min-h-9 shrink-0 items-center gap-3 border-b border-border py-1.5">
      <span className="shrink-0">
        <Signal tone={tone}>{label}</Signal>
      </span>
      <p className="t-h3 min-w-0 flex-1 truncate">{text}</p>
      {why && <WhyPopover>{why}</WhyPopover>}
    </div>
  )
}

export interface Stat {
  label: ReactNode
  value: ReactNode
  sub?: ReactNode
  tone?: Tone
}

const TONE_TEXT: Record<Tone, string> = { up: "ui-text-green", down: "ui-text-red", watch: "text-warn" }

/** Slim key-number row: never more than four figures. */
export function StatBar({ items }: { items: Stat[] }) {
  return (
    <dl className="grid shrink-0 grid-cols-2 gap-x-6 gap-y-2 border-b border-border py-2 @3xl:grid-cols-4">
      {items.slice(0, 4).map((s, i) => (
        <div key={i} className="min-w-0">
          <dt className="t-micro truncate">{s.label}</dt>
          <dd className={cn("ui-mono text-[15px] leading-tight font-semibold", s.tone && TONE_TEXT[s.tone])}>{s.value}</dd>
          {s.sub && <dd className="t-micro truncate font-normal">{s.sub}</dd>}
        </div>
      ))}
    </dl>
  )
}

/** A chart or table with a one-line header. Hairlines, no boxes. */
export function Card({
  title,
  hint,
  actions,
  className,
  children,
}: {
  title: ReactNode
  hint?: ReactNode
  actions?: ReactNode
  className?: string
  children: ReactNode
}) {
  return (
    <section className={cn("flex min-h-0 min-w-0 flex-col", className)}>
      <header className="flex min-h-8 flex-wrap items-center justify-between gap-x-3 gap-y-1 border-b border-border py-1.5">
        <div className="flex min-w-0 items-baseline gap-2">
          <h2 className="t-label shrink-0">{title}</h2>
          {hint && <p className="t-micro truncate font-normal">{hint}</p>}
        </div>
        {actions && <div className="flex shrink-0 items-center gap-2">{actions}</div>}
      </header>
      <div className="flex min-h-0 flex-1 flex-col pt-2">{children}</div>
    </section>
  )
}

const SWATCH = {
  call: "bg-[var(--oi-call)]",
  put: "bg-[var(--oi-put)]",
  up: "bg-up",
  down: "bg-down",
  amber: "bg-warn",
  fg: "bg-foreground",
  muted: "bg-[var(--text-muted)]",
} as const

export function Legend({ items, className }: { items: { color: keyof typeof SWATCH; label: ReactNode }[]; className?: string }) {
  return (
    <ul className={cn("t-micro flex flex-wrap items-center gap-x-4 gap-y-1 font-normal", className)}>
      {items.map((x, i) => (
        <li key={i} className="flex items-center gap-1.5">
          <span aria-hidden className={cn("size-2 rounded-[2px]", SWATCH[x.color])} />
          {x.label}
        </li>
      ))}
    </ul>
  )
}

/** Number with a thin bar under it, used for OI inside tables. */
export function BarNumber({ value, max, side, text }: { value: number; max: number; side: OptType; text: string }) {
  return (
    <span className="ui-mono inline-flex min-w-[72px] flex-col items-end gap-0.5">
      {text}
      <span aria-hidden className="flex h-[3px] w-full justify-end">
        <span className={cn("h-full rounded-full", side === "CE" ? SWATCH.call : SWATCH.put)} style={{ width: `${max ? Math.min(100, (Math.abs(value) / max) * 100) : 0}%` }} />
      </span>
    </span>
  )
}

/** Side label coloured by option type: calls and puts use the OI palette, not red/green. */
export const sideTone = (s: OptType) => (s === "CE" ? "text-[var(--oi-call)]" : "text-[var(--oi-put)]")
