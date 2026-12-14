import { useEffect, useState } from "react"
import { Check as CheckIcon, ChevronDown, Clock, OctagonX } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible"
import { cn } from "@/lib/utils"
import type { Check, CheckState } from "./checks"

const LOOK: Record<CheckState, { icon: typeof CheckIcon; tone: string; word: string }> = {
  blocked: { icon: OctagonX, tone: "ui-text-red", word: "Blocked" },
  wait: { icon: Clock, tone: "text-warn", word: "Waiting" },
  pass: { icon: CheckIcon, tone: "ui-text-green", word: "OK" },
}

const ACTIONS: Record<NonNullable<Check["action"]>, string> = {
  enable: "Turn on",
  positions: "Positions",
  "reset-baseline": "Reset baseline",
  "override-target": "Keep trading",
  settings: "Change",
}

/** Self-ticking countdown, starting from the seconds left on the pause. */
function Countdown({ seconds }: { seconds: number }) {
  const [left, setLeft] = useState(seconds)
  useEffect(() => {
    const t = setInterval(() => setLeft((v) => Math.max(0, v - 1)), 1000)
    return () => clearInterval(t)
  }, [])
  const h = Math.floor(left / 3600)
  const m = Math.floor((left % 3600) / 60)
  return (
    <span className="ui-mono shrink-0 text-[10px] text-warn">
      {left > 0
        ? `${h > 0 ? `${h}h ` : ""}${m}m ${left % 60}s`
        : "ending now"}
    </span>
  )
}

/** One 22px row per check. The full detail is in the title attribute. */
export function Checklist({
  checks,
  onAction,
}: {
  checks: Check[]
  onAction: (a: NonNullable<Check["action"]>) => void
}) {
  const row = (c: Check) => {
    const look = LOOK[c.state]
    return (
      <li key={c.id} title={`${look.word}: ${c.title}. ${c.detail}`} className="flex min-w-0 gap-2 border-b border-[var(--border-default)]/50 py-1.5 last:border-b-0">
        <look.icon className={cn("mt-0.5 size-3.5 shrink-0", look.tone)} aria-hidden />
        <span className="sr-only">{look.word}: </span>
        <div className="min-w-0 flex-1">
          <div className="flex min-w-0 items-center gap-1.5">
            <span className="min-w-0 flex-1 text-[12px] leading-tight font-semibold text-foreground">{c.title}</span>
            {c.seconds != null && <Countdown key={c.seconds} seconds={c.seconds} />}
            {c.action && (
              <Button variant="outline" size="sm" className="h-5 shrink-0 px-1.5 text-[10px]" onClick={() => onAction(c.action!)}>
                {ACTIONS[c.action]}
              </Button>
            )}
          </div>
          <p className="mt-0.5 line-clamp-2 text-[11px] leading-snug text-secondary-text">{c.detail}</p>
        </div>
      </li>
    )
  }
  const stopping = (["blocked", "wait"] as const).flatMap((s) => checks.filter((c) => c.state === s))
  const passed = checks.filter((c) => c.state === "pass")
  return (
    <>
      <ul className="flex flex-col">{stopping.map(row)}</ul>
      <Collapsible defaultOpen={stopping.length === 0}>
        <CollapsibleTrigger className="group mt-1 flex h-6 w-full items-center gap-1.5 text-[11px] font-semibold text-secondary-text hover:text-foreground">
          <CheckIcon className="size-3 ui-text-green" aria-hidden />
          {passed.length} checks passed
          <ChevronDown className="ml-auto size-3 group-data-[state=open]:rotate-180" />
        </CollapsibleTrigger>
        <CollapsibleContent>
          <ul className="flex flex-col">{passed.map(row)}</ul>
        </CollapsibleContent>
      </Collapsible>
    </>
  )
}
