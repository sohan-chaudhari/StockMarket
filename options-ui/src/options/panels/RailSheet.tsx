import { useRef, useState, type ReactNode } from "react"
import { Maximize2, X } from "lucide-react"
import { ErrorBoundary } from "@/components/tv/ErrorBoundary"
import { Button } from "@/components/ui/button"
import { useOptions } from "../context"
import { CalendarPanel } from "./CalendarPanel"
import { ChainView } from "../pages/chain/ChainView"

/**
 * The options panel opened from the right tool strip. Like TradingView it floats over the page
 * (the page behind keeps its size) and its left edge drags to any width; the width resets to the default on refresh.
 * The host's rail only has to toggle `setSheet("chain" | "calendar")` and mount this once.
 */
export function RailSheet() {
  const { sheet, setSheet } = useOptions()
  const [width, setWidth] = useState(() => Math.round(Math.min(1080, Math.max(640, window.innerWidth * 0.62))))
  const dragging = useRef(false)
  if (!sheet) return null

  const clamp = (w: number) => Math.round(Math.min(Math.max(w, 420), window.innerWidth - 120))
  const resize = (w: number) => {
    const next = clamp(w)
    setWidth(next)
  }
  const chain = sheet === "chain"
  const w = chain ? width : 340
  const title = chain ? "Options" : "Calendar"
  const body: ReactNode = chain ? <ChainView variant="panel" /> : <CalendarPanel />

  return (
    <aside
      aria-label={title}
      onKeyDown={(e) => e.key === "Escape" && !e.defaultPrevented && setSheet(null)}
      style={{ "--panel-w": `${w}px` } as React.CSSProperties}
      className="ov-sheet fixed top-[calc(var(--header-h)+var(--ticker-h))] right-0 bottom-[var(--pnl-bar-h)] z-[66] flex w-[min(var(--panel-w),100vw-var(--rail-w))] flex-col border-l border-[var(--border-strong)] bg-background shadow-[var(--shadow-lg)] md:right-[var(--rail-w)]"
    >
      {chain && (
        <div
          role="separator"
          aria-orientation="vertical"
          aria-label="Resize panel"
          tabIndex={0}
          onKeyDown={(e) => {
            if (e.key === "ArrowLeft") resize(width + 40)
            if (e.key === "ArrowRight") resize(width - 40)
          }}
          onPointerDown={(e) => {
            dragging.current = true
            e.currentTarget.setPointerCapture(e.pointerId)
          }}
          onPointerMove={(e) => dragging.current && resize(window.innerWidth - e.clientX - 44)}
          onPointerUp={() => (dragging.current = false)}
          className="absolute inset-y-0 -left-1 z-10 w-2 cursor-col-resize hover:bg-brand-soft focus-visible:bg-brand-soft"
        />
      )}
      <div className="flex h-9 shrink-0 items-center justify-between border-b border-border pr-1.5 pl-3">
        <h2 className="text-[13px] font-semibold">{title}</h2>
        <div className="flex gap-0.5">
          {chain && (
            <Button
              variant="ghost"
              size="icon-xs"
              aria-label={width >= window.innerWidth - 140 ? "Restore panel width" : "Widen panel to full width"}
              title={width >= window.innerWidth - 140 ? "Restore width" : "Full width"}
              onClick={() => resize(width >= window.innerWidth - 140 ? Math.round(window.innerWidth * 0.62) : window.innerWidth)}
            >
              <Maximize2 />
            </Button>
          )}
          <Button variant="ghost" size="icon-xs" aria-label="Close panel" title="Close (Esc)" onClick={() => setSheet(null)}>
            <X />
          </Button>
        </div>
      </div>
      <div className={chain ? "flex min-h-0 flex-1 flex-col overflow-hidden px-2" : "ui-scroll min-h-0 flex-1 overflow-auto px-4 pb-4"}>
        <ErrorBoundary key={sheet}>{body}</ErrorBoundary>
      </div>
    </aside>
  )
}
