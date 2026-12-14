import { useCallback, useEffect, useState, type ReactNode } from "react"
import { useDefaultLayout, type PanelImperativeHandle } from "react-resizable-panels"
import { ResizableHandle, ResizablePanel, ResizablePanelGroup } from "@/components/ui/resizable"
import { cn } from "@/lib/utils"
import { RESET_EVENT } from "@/options/shared/events"
import type { TileCtl } from "./Tile"

export type TileId = "chart" | "oi" | "pcr" | "changes" | "smile" | "flows" | "call" | "numbers"

const VERSION = "v2"
const STORE = `ov-layout-${VERSION}-`
/** Header height: a panel folded top-to-bottom keeps just its header; folded sideways it keeps a 28px strip. */
const FOLD = 28

/**
 * The Overview's drag-to-resize frame (desktop):
 *
 *   ┌──────────── chart ───────────┬──── OI ────┬─ model call ─┐
 *   ├── PCR ──┬─ straddle ───┬─ IV smile ─┬ FII/DII ┤─ key numbers ┤
 *
 * Every divider drags, every panel folds and maximises, and sizes reset to the default on every refresh.
 */
export function OverviewLayout({ tile }: { tile: (id: TileId, ctl: TileCtl) => ReactNode }) {
  const [epoch, setEpoch] = useState(0)
  useEffect(() => {
    const reset = () => {
      memory.clear()
      setEpoch((n) => n + 1)
    }
    window.addEventListener(RESET_EVENT, reset)
    return () => window.removeEventListener(RESET_EVENT, reset)
  }, [])
  return <Frame key={epoch} tile={tile} />
}

function Frame({ tile }: { tile: (id: TileId, ctl: TileCtl) => ReactNode }) {
  // Panel handles and the fold-animation timer; only touched in event handlers.
  const [live] = useState(() => new Live())
  const [folded, setFolded] = useState<Set<TileId>>(new Set())
  const [max, setMax] = useState<TileId | null>(null)
  const [anim, setAnim] = useState(false)

  useEffect(() => {
    if (!max) return
    const esc = (e: KeyboardEvent) => e.key === "Escape" && setMax(null)
    window.addEventListener("keydown", esc)
    return () => window.removeEventListener("keydown", esc)
  }, [max])
  useEffect(() => () => live.stop(), [live])

  const sync = useCallback((id: TileId) => {
    const isFolded = live.get(id)?.isCollapsed() ?? false
    setFolded((s) => {
      if (s.has(id) === isFolded) return s
      const next = new Set(s)
      if (isFolded) next.add(id)
      else next.delete(id)
      return next
    })
  }, [live])

  const toggle = useCallback((id: TileId) => {
    const p = live.get(id)
    if (!p) return
    // Animate only button-driven folds; dragging must stay instant.
    setAnim(true)
    live.later(() => setAnim(false), 280)
    if (p.isCollapsed()) p.expand()
    else p.collapse()
  }, [live])

  const ctl = (id: TileId, axis: TileCtl["axis"]): TileCtl => ({
    axis,
    collapsed: folded.has(id),
    maximized: max === id,
    onCollapse: () => toggle(id),
    onMaximize: () => setMax((m) => (m === id ? null : id)),
  })

  const panel = (id: TileId, axis: TileCtl["axis"], size: string, min: number) => (
    <ResizablePanel
      id={id}
      panelRef={(h) => {
        live.set(id, h)
      }}
      defaultSize={size}
      minSize={min}
      collapsible
      collapsedSize={FOLD}
      onResize={() => sync(id)}
      className="flex min-h-0 min-w-0"
    >
      {tile(id, ctl(id, axis))}
    </ResizablePanel>
  )

  return (
    <div className="relative flex min-h-0 flex-1">
      {/* The resize frame stays mounted while a panel is maximised, so its sizes and charts survive. */}
      <div className={cn("flex min-h-0 flex-1", anim && "ov-anim", max && "invisible")} aria-hidden={max ? true : undefined}>
        <Group id="main" orientation="horizontal" ids={["left", "right"]}>
          <ResizablePanel id="left" defaultSize="76" minSize={420} className="flex min-h-0 min-w-0">
            <Group id="left" orientation="vertical" ids={["top", "bottom"]}>
              <ResizablePanel id="top" defaultSize="60" minSize={160} className="flex min-h-0 min-w-0">
                <Group id="top" orientation="horizontal" ids={["chart", "oi"]}>
                  {panel("chart", "row", "61", 260)}
                  <Split />
                  {panel("oi", "row", "39", 220)}
                </Group>
              </ResizablePanel>
              <Split />
              <ResizablePanel id="bottom" defaultSize="40" minSize={120} className="flex min-h-0 min-w-0">
                <Group id="bottom" orientation="horizontal" ids={["pcr", "changes", "smile", "flows"]}>
                  {panel("pcr", "row", "25", 170)}
                  <Split />
                  {panel("changes", "row", "25", 200)}
                  <Split />
                  {panel("smile", "row", "25", 170)}
                  <Split />
                  {panel("flows", "row", "25", 170)}
                </Group>
              </ResizablePanel>
            </Group>
          </ResizablePanel>
          <Split />
          <ResizablePanel id="right" defaultSize="24" minSize={250} maxSize={460} className="flex min-h-0 min-w-0">
            <Group id="right" orientation="vertical" ids={["call", "numbers"]}>
              {panel("call", "col", "60", 150)}
              <Split />
              {panel("numbers", "col", "40", 150)}
            </Group>
          </ResizablePanel>
        </Group>
      </div>
      {max && (
        <div className="ov-zoom absolute inset-0 flex min-h-0">
          {tile(max, ctl(max, "col"))}
        </div>
      )}
    </div>
  )
}

class Live {
  private handles = new Map<TileId, PanelImperativeHandle | null>()
  private timer = 0
  get(id: TileId) {
    return this.handles.get(id)
  }
  set(id: TileId, h: PanelImperativeHandle | null) {
    this.handles.set(id, h)
  }
  later(fn: () => void, ms: number) {
    window.clearTimeout(this.timer)
    this.timer = window.setTimeout(fn, ms)
  }
  stop() {
    window.clearTimeout(this.timer)
  }
}

/** Sizes live only in memory: they survive page switches but a refresh restores the default layout. */
const memory = new Map<string, string>()
const memoryStorage = {
  getItem: (k: string) => memory.get(k) ?? null,
  setItem: (k: string, v: string) => void memory.set(k, v),
}

/** A resize group whose sizes persist until the page is refreshed. */
function Group({ id, ids, orientation, children }: { id: string; ids: string[]; orientation: "horizontal" | "vertical"; children: ReactNode }) {
  const saved = useDefaultLayout({ id: `${STORE}${id}`, panelIds: ids, storage: memoryStorage })
  return (
    <ResizablePanelGroup id={`${STORE}${id}`} orientation={orientation} defaultLayout={saved.defaultLayout} onLayoutChanged={saved.onLayoutChanged} className="min-h-0 min-w-0">
      {children}
    </ResizablePanelGroup>
  )
}

function Split() {
  return <ResizableHandle className="ov-split z-10 after:!w-2 aria-[orientation=horizontal]:after:!h-2 aria-[orientation=horizontal]:after:!w-full" />
}
