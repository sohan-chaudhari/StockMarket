import { lazy, Suspense, useCallback, useState } from "react"
import { toast } from "sonner"
import { PillTabs } from "@/components/tv/controls"
import type { OptType } from "@/data/mock"
import { int } from "@/lib/format"
import { cn } from "@/lib/utils"
import { useOptions } from "../../context"
import { useDrafts } from "../strategies/store"
import { ChainTab } from "./ChainTab"
import { atmOf, expiryById, shortDate } from "./data"
import { Screener } from "./Screener"
import { TimeDecay } from "./TimeDecay"
import type { AddRequest, ChainSettings } from "./types"

const Builder = lazy(() => import("../strategies/Builder").then((m) => ({ default: m.Builder })))
const Drafts = lazy(() => import("../strategies/Drafts").then((m) => ({ default: m.Drafts })))
const Finder = lazy(() => import("../strategies/Finder").then((m) => ({ default: m.Finder })))

/** Chain tools, on the chain page and in the side panel. */
const CHAIN_TABS = [
  { value: "chain", label: "Chain" },
  { value: "decay", label: "Time decay" },
  { value: "screener", label: "Screener" },
] as const

/** The side panel also carries the strategy tools, as in TradingView's options panel. */
const PANEL_TABS = [
  { value: "chain", label: "Chain" },
  { value: "build", label: "Strategy builder" },
  { value: "find", label: "Strategy finder" },
  { value: "drafts", label: "My drafts" },
  { value: "decay", label: "Time decay" },
  { value: "screener", label: "Screener" },
] as const

type Tab = (typeof PANEL_TABS)[number]["value"]

const DEFAULTS: ChainSettings = { range: "10", sides: "both", set: "prices", custom: null, collapsed: [], open: null }

export function ChainView({ variant }: { variant: "page" | "panel" }) {
  const { u, expiry, setExpiryId, read, legs, addLeg, tab: routeTab, go, sheetTab, setSheetTab } = useOptions()
  const panel = variant === "panel"
  const drafts = useDrafts()
  const tabs = panel ? PANEL_TABS : CHAIN_TABS

  const panelTab = (PANEL_TABS.find((t) => t.value === sheetTab)?.value ?? "chain") as Tab
  const setPanelTab = setSheetTab
  const tab: Tab = panel ? panelTab : (CHAIN_TABS.find((t) => t.value === routeTab)?.value ?? "chain")
  const setTab = useCallback((next: Tab) => (panel ? setPanelTab(next) : go("chain", next === "chain" ? "" : next)), [panel, go, setPanelTab])

  const [settings, setSettings] = useState<ChainSettings>(DEFAULTS)
  const patch = (p: Partial<ChainSettings>) => setSettings((s) => ({ ...s, ...p }))

  // The chain's own expiry choices follow the header expiry until changed here;
  // `base` remembers which header expiry the choice was made under.
  const [multi, setMulti] = useState({ base: expiry.id, ids: [expiry.id] })
  const expiryIds = multi.base === expiry.id ? multi.ids : [expiry.id]
  const [single, setSingle] = useState({ base: expiry.id, id: expiry.id })
  const expiryId = single.base === expiry.id ? single.id : expiry.id

  const setExpiryIds = (ids: string[]) => setMulti({ base: expiry.id, ids })
  const setSingleExpiry = (id: string) => setSingle({ base: expiry.id, id })

  // In the panel the builder is one tab away, so stay in the panel.
  const openBuilder = () => {
    if (panel) setPanelTab("build")
    else go("strategies", "build")
  }

  const add = ({ expiryId: legExpiry, side, type, strike, price }: AddRequest) => {
    const switching = legExpiry !== expiry.id
    if (switching) {
      // The builder prices one expiry at a time; keep this view's own choices as they are.
      setExpiryId(legExpiry)
      setMulti({ base: legExpiry, ids: expiryIds })
      setSingle({ base: legExpiry, id: expiryId })
    }
    addLeg({ side, type, strike, price })
    toast.success(`${side === "BUY" ? "Buy" : "Sell"} ${int(strike)} ${type} added to the builder`, {
      description: switching ? `Builder is now on ${shortDate(expiryById(legExpiry))}${legs.length ? "; earlier legs were cleared." : "."}` : `${shortDate(expiryById(legExpiry))} expiry · 1 lot`,
      action: { label: "Open builder", onClick: openBuilder },
    })
  }

  const showInChain = (id: string, strike: number, type: OptType) => {
    if (!expiryIds.includes(id)) setExpiryIds([id])
    const distance = Math.abs(strike - atmOf(u)) / u.step
    setSettings((s) => {
      const range = s.range !== "all" && distance > Number(s.range) ? (distance <= 15 ? "15" : "all") : s.range
      return {
        ...s,
        range,
        sides: s.sides === "both" || s.sides === type ? s.sides : "both",
        collapsed: s.collapsed.filter((x) => x !== id),
        open: { expiryId: id, strike, type },
      }
    })
    setTab("chain")
  }

  return (
    <div className={cn("flex min-h-0 min-w-0 flex-1 flex-col", !panel && "pr-1")}>
      <div className="flex h-9 shrink-0 items-center overflow-x-auto [scrollbar-width:none]">
        <PillTabs label={panel ? "Options tools" : "Option chain views"} size="sm" value={tab} onChange={setTab} options={tabs.map((t) => (t.value === "drafts" ? { ...t, label: `My drafts (${drafts.length})` } : t))} />
      </div>

      <div key={tab} className="ov-tabbody flex min-h-0 flex-1 flex-col">
        {tab === "chain" && (
          <ChainTab u={u} bias={read.bias} expiryIds={expiryIds} onExpiryIds={setExpiryIds} settings={settings} onSettings={patch} onAdd={add} onBuilder={openBuilder} />
        )}
        {(tab === "build" || tab === "find") && (
          <Suspense fallback={<p className="t-micro p-4">Loading…</p>}>
            <div className={cn("@container flex min-h-0 flex-1 flex-col", tab === "find" && "overflow-auto")}>{tab === "build" ? <Builder compact /> : <Finder />}</div>
          </Suspense>
        )}
        {tab === "drafts" && (
          <Suspense fallback={<p className="t-micro p-4">Loading…</p>}>
            <div className="flex min-h-0 flex-1 flex-col pt-2">
              <Drafts />
            </div>
          </Suspense>
        )}
        {tab === "decay" && <TimeDecay u={u} expiryId={expiryId} onExpiry={setSingleExpiry} onAdd={add} onShow={showInChain} />}
        {tab === "screener" && <Screener u={u} expiryId={expiryId} onExpiry={setSingleExpiry} onAdd={add} onShow={showInChain} />}
      </div>
    </div>
  )
}
