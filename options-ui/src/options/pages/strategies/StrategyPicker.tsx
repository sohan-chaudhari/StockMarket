import { useMemo, useState } from "react"
import { ChevronDown } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from "@/components/ui/command"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import type { Expiry, Underlying } from "@/data/mock"
import { cn } from "@/lib/utils"
import { useOptions } from "@/options/context"
import { atmOf, legsFromTemplate, pnlAt } from "./math"
import { TEMPLATES, VIEW_KEYS, type Template } from "./templates"

/** Tiny payoff shape: green above zero, red below. */
export function Sparkline({ tpl, u, exp, className }: { tpl: Template; u: Underlying; exp: Expiry; className?: string }) {
  const { path, zero } = useMemo(() => {
    const legs = legsFromTemplate(tpl, u, exp)
    const day = Math.min(...legs.map((l) => (l.expiryId === exp.id ? exp.days : Infinity)), exp.days)
    const ys = Array.from({ length: 49 }, (_, i) => pnlAt(legs, atmOf(u) + (i - 24) * u.step * 0.5, day, 0, u, exp))
    const hi = Math.max(0, ...ys)
    const lo = Math.min(0, ...ys)
    const y = (v: number) => 2 + ((hi - v) / (hi - lo || 1)) * 28
    return { path: ys.map((v, i) => `${i ? "L" : "M"}${((i / 48) * 100).toFixed(1)} ${y(v).toFixed(1)}`).join(""), zero: y(0) }
  }, [tpl, u, exp])

  const clip = `spark-${tpl.id}`
  return (
    <svg viewBox="0 0 100 32" preserveAspectRatio="none" className={cn("h-8 w-full", className)} aria-hidden="true">
      <clipPath id={`${clip}-up`}>
        <rect x="0" y="0" width="100" height={zero} />
      </clipPath>
      <clipPath id={`${clip}-down`}>
        <rect x="0" y={zero} width="100" height={32 - zero} />
      </clipPath>
      <line x1="0" x2="100" y1={zero} y2={zero} stroke="var(--border-strong)" strokeDasharray="2 3" vectorEffect="non-scaling-stroke" />
      <path d={path} fill="none" stroke="var(--market-green)" strokeWidth="1.5" vectorEffect="non-scaling-stroke" clipPath={`url(#${clip}-up)`} />
      <path d={path} fill="none" stroke="var(--market-red)" strokeWidth="1.5" vectorEffect="non-scaling-stroke" clipPath={`url(#${clip}-down)`} />
    </svg>
  )
}

/** One compact control: shows the current strategy; opens a searchable list grouped by market view. */
export function StrategyPicker({ active, onPick }: { active: string; onPick: (t: Template) => void }) {
  const { u, expiry } = useOptions()
  const [open, setOpen] = useState(false)
  const current = TEMPLATES.find((t) => t.name === active)

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          variant="outline"
          aria-label={`Strategy: ${active || "none chosen"}. Change strategy`}
          className="ctl w-full justify-between gap-2 !bg-transparent px-2.5 hover:!bg-[var(--bg-elevated)]"
        >
          <span className="flex min-w-0 items-center gap-2">
            <span className="t-micro shrink-0">Strategy</span>
            <span className="t-label truncate text-foreground">{active || "Choose a strategy"}</span>
          </span>
          <span className="flex shrink-0 items-center gap-2">
            {current && <Sparkline tpl={current} u={u} exp={expiry} className="h-5 w-14" />}
            <ChevronDown className="size-3.5 text-secondary-text" />
          </span>
        </Button>
      </PopoverTrigger>
      <PopoverContent align="start" className="z-[100] w-[min(440px,calc(100vw-2rem))] gap-0 p-0">
        <Command>
          <CommandInput placeholder={`Search ${TEMPLATES.length} strategies`} aria-label="Search strategies" />
          <CommandList className="ui-scroll max-h-[min(60vh,420px)]">
            <CommandEmpty>No strategy matches.</CommandEmpty>
            {VIEW_KEYS.map((view) => (
              <CommandGroup key={view} heading={view}>
                {TEMPLATES.filter((t) => t.view === view).map((t) => (
                  <CommandItem
                    key={t.id}
                    value={`${t.name} ${t.description}`}
                    onSelect={() => {
                      onPick(t)
                      setOpen(false)
                    }}
                    className={cn("gap-3 py-1.5", t.name === active && "bg-brand-soft")}
                  >
                    <Sparkline tpl={t} u={u} exp={expiry} className="h-7 w-24 shrink-0" />
                    <span className="flex min-w-0 flex-1 flex-col">
                      <span className="t-label truncate text-foreground">{t.name}</span>
                      <span className="t-micro truncate font-normal">{t.description}</span>
                    </span>
                  </CommandItem>
                ))}
              </CommandGroup>
            ))}
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  )
}
