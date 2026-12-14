import type { ReactNode } from "react"
import { cn } from "@/lib/utils"

/** Open-layout section (rulebook §11.1): heading + one-line meaning + actions, separated by a hairline. */
export function Section({
  title,
  hint,
  actions,
  children,
  className,
}: {
  title?: ReactNode
  /** One plain-English line saying what this tells the trader. */
  hint?: ReactNode
  actions?: ReactNode
  children: ReactNode
  className?: string
}) {
  return (
    <section className={cn("min-w-0 border-b border-border py-2.5", className)}>
      {(title || actions) && (
        <div className="mb-2 flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
          <div className="min-w-0">
            {title && <h2 className="t-h3">{title}</h2>}
            {hint && <p className="t-micro mt-1 font-normal">{hint}</p>}
          </div>
          {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
        </div>
      )}
      {children}
    </section>
  )
}

export interface StatItem {
  label: ReactNode
  value: ReactNode
  sub?: ReactNode
  tone?: "up" | "down" | "watch"
}

const toneText = { up: "ui-text-green", down: "ui-text-red", watch: "text-warn" }

/** Hairline-separated key numbers. Never boxed. */
export function Stats({ items, className }: { items: StatItem[]; className?: string }) {
  return (
    <dl className={cn("ov-stats", className)}>
      {items.map((s, i) => (
        <div key={i} className="min-w-0">
          <dt className="t-micro">{s.label}</dt>
          <dd className={cn("ui-mono mt-1 text-[16px] leading-tight font-semibold", s.tone && toneText[s.tone])}>{s.value}</dd>
          {s.sub && <dd className="t-micro mt-1 font-normal">{s.sub}</dd>}
        </div>
      ))}
    </dl>
  )
}

/** Status = dot + text, never a pill (rulebook §11.1). */
export function Signal({ tone, children }: { tone?: "up" | "down" | "watch"; children: ReactNode }) {
  return (
    <span className="ui-signal" data-tone={tone}>
      {children}
    </span>
  )
}

/** The "what is the market doing, in one sentence" line at the top of a view. */
export function Headline({ tone, label, text, points }: { tone: "up" | "down" | "watch"; label: string; text: ReactNode; points?: { title: string; text: ReactNode }[] }) {
  return (
    <div className="border-b border-border py-4">
      <Signal tone={tone}>{label}</Signal>
      <p className="t-h2 mt-1.5 max-w-[90ch]">{text}</p>
      {points && (
        <dl className="mt-3 grid gap-x-6 gap-y-2 md:grid-cols-3">
          {points.map((p) => (
            <div key={p.title}>
              <dt className="t-micro">{p.title}</dt>
              <dd className="t-body mt-0.5 text-secondary-text">{p.text}</dd>
            </div>
          ))}
        </dl>
      )}
    </div>
  )
}
