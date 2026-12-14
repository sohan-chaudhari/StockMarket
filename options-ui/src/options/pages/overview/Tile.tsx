import type { ReactNode } from "react"
import { ArrowUpRight, ChevronsDownUp, ChevronsLeftRight, ChevronsUpDown, Info, Maximize2, Minimize2 } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { cn } from "@/lib/utils"

export { MiniToggle } from "@/components/tv/controls"

/** How the layout drives a tile: which way it folds and whether it is the maximised one. */
export interface TileCtl {
  /** "row" = sits in a left-to-right group, so it folds into a narrow strip; "col" = folds to its header. */
  axis: "row" | "col"
  collapsed: boolean
  maximized: boolean
  onCollapse: () => void
  onMaximize: () => void
}

/**
 * One TradingView-style panel: a 28px header and a body that fills the rest.
 * Panels sit edge to edge, split by 1px dividers that the user drags; never boxed cards.
 * Double-click the header to maximise; the fold button shrinks it to its header (or a side strip).
 */
export function Tile({
  title,
  hint,
  actions,
  onOpen,
  openLabel = "Open full page",
  ctl,
  className,
  bodyClassName,
  children,
}: {
  title: ReactNode
  /** One-sentence plain-English explanation, shown from the (i) icon. */
  hint?: ReactNode
  /** Small controls or a headline number; hidden when the panel is too narrow to hold them. */
  actions?: ReactNode
  onOpen?: () => void
  openLabel?: string
  ctl?: TileCtl
  className?: string
  bodyClassName?: string
  children: ReactNode
}) {
  // Folded sideways: a narrow strip with the title running down it. Click anywhere to unfold.
  if (ctl?.collapsed && ctl.axis === "row") {
    return (
      <button
        type="button"
        onClick={ctl.onCollapse}
        title={`Show ${typeof title === "string" ? title : "panel"}`}
        className="flex h-full w-full flex-col items-center gap-2 bg-background py-2 text-secondary-text hover:bg-[var(--row-hover)] hover:text-foreground"
      >
        <ChevronsLeftRight className="size-3.5 shrink-0" />
        <span className="truncate text-[12px] font-semibold [writing-mode:vertical-rl]">{title}</span>
      </button>
    )
  }

  const folded = ctl?.collapsed && ctl.axis === "col"
  return (
    <section className={cn("group/tile @container/tile flex h-full w-full min-h-0 min-w-0 flex-col overflow-hidden bg-background", className)}>
      <header
        className="flex min-h-7 shrink-0 select-none flex-wrap items-center gap-x-1.5 pl-2 pr-1 whitespace-nowrap"
        onDoubleClick={(e) => {
          if (ctl && !(e.target as HTMLElement).closest("button,[role=radiogroup]")) ctl.onMaximize()
        }}
      >
        <h3 className="h-7 shrink-0 truncate text-[12px] leading-7 font-semibold">{title}</h3>
        {hint && (
          <Tooltip>
            <TooltipTrigger asChild>
              <button type="button" aria-label="What is this?" className="shrink-0 text-faint hover:text-foreground">
                <Info className="size-3" />
              </button>
            </TooltipTrigger>
            <TooltipContent side="bottom" className="max-w-64 text-[12px]">
              {hint}
            </TooltipContent>
          </Tooltip>
        )}
        <span className="min-w-1 flex-1" />
        {actions && !folded && (
          <div className="order-last flex h-6 w-full items-center gap-1.5 overflow-x-auto pb-0.5 [scrollbar-width:none] @[500px]/tile:order-none @[500px]/tile:h-7 @[500px]/tile:w-auto @[500px]/tile:pb-0">
            {actions}
          </div>
        )}
        <div className="flex shrink-0 items-center text-faint opacity-80 transition-opacity group-hover/tile:opacity-100 focus-within:opacity-100">
          {onOpen && (
            <Button variant="ghost" size="icon-xs" aria-label={openLabel} title={openLabel} onClick={onOpen}>
              <ArrowUpRight />
            </Button>
          )}
          {ctl && !ctl.maximized && (
            <Button
              variant="ghost"
              size="icon-xs"
              aria-label={ctl.collapsed ? "Expand panel" : "Collapse panel"}
              title={ctl.collapsed ? "Expand panel" : "Collapse panel"}
              aria-expanded={!ctl.collapsed}
              onClick={ctl.onCollapse}
            >
              {ctl.collapsed ? <ChevronsUpDown /> : ctl.axis === "row" ? <ChevronsLeftRight /> : <ChevronsDownUp />}
            </Button>
          )}
          {ctl && (
            <Button
              variant="ghost"
              size="icon-xs"
              aria-label={ctl.maximized ? "Restore layout" : "Maximise panel"}
              title={ctl.maximized ? "Restore layout (Esc)" : "Maximise panel (double-click header)"}
              onClick={ctl.onMaximize}
            >
              {ctl.maximized ? <Minimize2 /> : <Maximize2 />}
            </Button>
          )}
        </div>
      </header>
      {!folded && <div className={cn("relative min-h-0 flex-1", bodyClassName)}>{children}</div>}
    </section>
  )
}
