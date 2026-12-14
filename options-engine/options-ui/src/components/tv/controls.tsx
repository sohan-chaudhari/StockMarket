import { useLayoutEffect, useRef, useState, type ReactNode } from "react"
import { Check, ChevronDown } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuTrigger } from "@/components/ui/dropdown-menu"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"
import { cn } from "@/lib/utils"

export interface Choice<T extends string = string> {
  value: T
  label: ReactNode
  /** Small grey/red tag on the right, e.g. "5 DTE". */
  hint?: ReactNode
  group?: string
}

/**
 * TradingView-style pill tabs: grey pills, the active one white with dark text; the white pill
 * slides to the chosen tab. size "lg" = page sub-tabs, "sm" = switches inside a section.
 */
export function PillTabs<T extends string>({
  value,
  onChange,
  options,
  size = "lg",
  label,
  className,
}: {
  value: T
  onChange: (v: T) => void
  options: readonly { value: T; label: ReactNode }[]
  size?: "lg" | "sm"
  label: string
  className?: string
}) {
  const box = useRef<HTMLDivElement>(null)
  const [bar, setBar] = useState<{ x: number; w: number } | null>(null)
  // Measure the active tab and move the underline there; re-measure when the row resizes.
  useLayoutEffect(() => {
    const el = box.current
    if (!el) return
    const place = () => {
      const on = el.querySelector<HTMLElement>('[data-state="on"]')
      setBar(on ? { x: on.offsetLeft, w: on.offsetWidth } : null)
    }
    place()
    const ro = new ResizeObserver(place)
    ro.observe(el)
    el.querySelectorAll<HTMLElement>("[data-state]").forEach((item) => ro.observe(item))
    document.fonts?.ready.then(place)
    return () => ro.disconnect()
  }, [value, options.length])
  return (
    <ToggleGroup
      ref={box}
      type="single"
      value={value}
      onValueChange={(v) => v && onChange(v as T)}
      aria-label={label}
      spacing={0}
      className={cn("relative isolate max-w-full overflow-x-auto [scrollbar-width:none]", size === "lg" ? "gap-1.5" : "gap-1", className)}
    >
      {options.map((o) => (
        <ToggleGroupItem
          key={o.value}
          value={o.value}
          className={cn(
            "relative shrink-0 !rounded-full !bg-transparent font-medium whitespace-nowrap text-[var(--tv-pill-text)] transition-colors duration-200",
            "before:absolute before:inset-0 before:-z-10 before:rounded-full before:bg-[var(--tv-pill)] before:transition-colors hover:before:bg-[var(--tv-pill-hover)]",
            "data-[state=on]:text-[var(--tv-pill-on-text)] data-[state=on]:before:bg-transparent",
            size === "lg" ? "h-[30px] min-w-[72px] justify-center px-4 text-[13px]" : "h-[26px] min-w-[52px] justify-center px-3.5 text-[12px]",
          )}
        >
          <span className="relative z-[2]">{o.label}</span>
        </ToggleGroupItem>
      ))}
      {bar && (
        <span
          aria-hidden
          className="ov-tab-bar pointer-events-none absolute inset-y-0 left-0 z-[1] rounded-full bg-[var(--tv-pill-on)] shadow-[0_1px_2px_rgba(0,0,0,.35)]"
          style={{ width: bar.w, transform: `translateX(${bar.x}px)` }}
        />
      )}
    </ToggleGroup>
  )
}

/** Tiny segmented switch for panel headers and chart toolbars (TradingView's "5m 15m 1h" row). */
export function MiniToggle<T extends string>({
  value,
  onChange,
  options,
  label,
}: {
  value: T
  onChange: (v: T) => void
  options: readonly { value: T; label: ReactNode; title?: string }[]
  label: string
}) {
  return (
    <div role="radiogroup" aria-label={label} className="flex shrink-0 rounded-[var(--radius-sm)] bg-[var(--bg-elevated)] p-px">
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          role="radio"
          aria-checked={value === o.value}
          title={o.title}
          onClick={() => onChange(o.value)}
          className={cn(
            "h-5 rounded-[3px] px-1.5 text-[11px] leading-none text-secondary-text transition-colors hover:text-foreground",
            value === o.value && "bg-background font-semibold text-foreground shadow-sm",
          )}
        >
          {o.label}
        </button>
      ))}
    </div>
  )
}

/** The outlined dropdown button used in every toolbar row. */
function TriggerButton({ children, className, ...props }: React.ComponentProps<typeof Button>) {
  return (
    <Button
      type="button"
      variant="outline"
      className={cn("ctl t-label gap-1.5 !bg-transparent px-3 text-[13px] font-medium hover:!bg-[var(--bg-elevated)]", className)}
      {...props}
    >
      {children}
      <ChevronDown className="size-3.5 text-secondary-text" />
    </Button>
  )
}

export function FilterSelect<T extends string>({
  value,
  onChange,
  options,
  label,
  prefix,
  className,
}: {
  value: T
  onChange: (v: T) => void
  options: readonly Choice<T>[]
  /** Accessible name and menu heading. */
  label: string
  /** Quiet text before the selected value inside the button. */
  prefix?: ReactNode
  className?: string
}) {
  const current = options.find((o) => o.value === value)
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <TriggerButton aria-label={label} className={className}>
          {prefix && <span className="text-secondary-text">{prefix}</span>}
          {current?.label ?? label}
        </TriggerButton>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="z-[100] max-h-[360px] min-w-[200px]">
        <DropdownMenuLabel className="t-micro">{label}</DropdownMenuLabel>
        {options.map((o, i) => (
          <div key={o.value}>
            {o.group && o.group !== options[i - 1]?.group && <DropdownMenuLabel className="t-micro pt-2 uppercase">{o.group}</DropdownMenuLabel>}
            <DropdownMenuItem onSelect={() => onChange(o.value)} className="t-label gap-2">
              <span className="flex-1">{o.label}</span>
              {o.hint && <span className="ui-mono text-[11px] text-secondary-text">{o.hint}</span>}
              <Check className={cn("size-3.5", o.value !== value && "invisible")} />
            </DropdownMenuItem>
          </div>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

/** Checkbox dropdown (expiry dates, columns …). `min` keeps at least that many ticked. */
export function FilterMulti<T extends string>({
  values,
  onChange,
  options,
  label,
  summary,
  min = 1,
  compact = false,
}: {
  values: T[]
  onChange: (v: T[]) => void
  options: readonly Choice<T>[]
  label: string
  summary: ReactNode
  min?: number
  /** Small 20px trigger for panel headers. */
  compact?: boolean
}) {
  const toggle = (v: T) => {
    const next = values.includes(v) ? values.filter((x) => x !== v) : options.map((o) => o.value).filter((x) => x === v || values.includes(x))
    if (next.length >= min) onChange(next)
  }
  return (
    <Popover>
      <PopoverTrigger asChild>
        {compact ? (
          <button
            type="button"
            aria-label={label}
            title={label}
            className="flex h-5 shrink-0 items-center gap-1 rounded-[3px] px-1.5 text-[11px] text-secondary-text hover:bg-[var(--bg-elevated)] hover:text-foreground data-[state=open]:bg-[var(--bg-elevated)] data-[state=open]:text-foreground"
          >
            {summary}
            <ChevronDown className="size-3" />
          </button>
        ) : (
          <TriggerButton aria-label={label}>{summary}</TriggerButton>
        )}
      </PopoverTrigger>
      <PopoverContent align="start" className="z-[100] w-60 gap-0 p-1">
        <p className="t-micro px-2 py-1.5">{label}</p>
        <div className="ui-scroll max-h-[300px] overflow-y-auto">
          {options.map((o) => (
            <label key={o.value} className="t-label flex h-8 cursor-pointer items-center gap-2 rounded-[var(--radius-sm)] px-2 hover:bg-[var(--bg-elevated)]">
              <Checkbox checked={values.includes(o.value)} onCheckedChange={() => toggle(o.value)} />
              <span className="flex-1">{o.label}</span>
              {o.hint && <span className="ui-mono text-[11px] text-secondary-text">{o.hint}</span>}
            </label>
          ))}
        </div>
        <button
          type="button"
          className="t-label mt-1 h-8 w-full border-t border-border text-left text-secondary-text hover:text-foreground"
          onClick={() => onChange(options.map((o) => o.value))}
        >
          <span className="px-2">Select all</span>
        </button>
      </PopoverContent>
    </Popover>
  )
}
