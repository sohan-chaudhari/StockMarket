import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react"
import { EXPIRIES, POSITIONS, UNDERLYINGS, buildChain, readMarket, type StrategyLeg } from "@/data/mock"
import { OptionsContext, type OptionsContextValue, type PageId, type SheetId } from "./context"

const PAGE_IDS: PageId[] = ["today", "chain", "insights", "strategies", "paper"]

/** `#/insights/volatility` → page + sub-tab, so every view is linkable and Back works. */
function parseHash() {
  const [p, tab = ""] = window.location.hash.replace(/^#\/?/, "").split("/")
  return { page: PAGE_IDS.includes(p as PageId) ? (p as PageId) : "today", tab }
}

let legSeq = 0

export function OptionsProvider({ children }: { children: ReactNode }) {
  const [symbol, setSymbolRaw] = useState("NIFTY")
  const [expiryId, setExpiryRaw] = useState(EXPIRIES[0].id)
  const [legs, setLegs] = useState<StrategyLeg[]>([])
  const [positions, setPositions] = useState(POSITIONS)
  const [route, setRoute] = useState(parseHash)
  const [sheet, setSheet] = useState<SheetId>(null)
  const [sheetTab, setSheetTab] = useState("chain")

  // The chain and the builder / finder live in the side panel only (one home each).
  // Old links to those pages open the panel on the right tab instead.
  const panelTabFor = (page: string, tab: string) =>
    page === "chain" ? tab || "chain" : page === "strategies" && (tab === "build" || tab === "find" || tab === "drafts") ? tab : null

  useEffect(() => {
    const on = () => {
      const next = parseHash()
      const t = panelTabFor(next.page, next.tab)
      if (t) {
        setSheetTab(t === "heatmap" || t === "best" ? "chain" : t)
        setSheet("chain")
        window.history.replaceState(null, "", next.page === "chain" ? "#/today" : "#/strategies")
        setRoute(next.page === "chain" ? { page: "today", tab: "" } : { page: "strategies", tab: "" })
        return
      }
      setRoute(next)
    }
    on()
    window.addEventListener("hashchange", on)
    return () => window.removeEventListener("hashchange", on)
  }, [])

  const go = useCallback((page: PageId, tab = "") => {
    const t = panelTabFor(page, tab)
    if (t) {
      setSheetTab(t)
      setSheet("chain")
      return
    }
    window.location.hash = tab ? `/${page}/${tab}` : `/${page}`
    window.scrollTo({ top: 0 })
  }, [])

  const u = UNDERLYINGS.find((x) => x.symbol === symbol)!
  const expiry = EXPIRIES.find((e) => e.id === expiryId)!
  const chain = useMemo(() => buildChain(u, expiry), [u, expiry])
  const read = useMemo(() => readMarket(u, expiry, chain), [u, expiry, chain])

  const value: OptionsContextValue = {
    u,
    // Legs are priced off one index and one expiry, so a change clears them.
    setSymbol: (s) => {
      setSymbolRaw(s)
      setLegs([])
    },
    expiry,
    setExpiryId: (id) => {
      setExpiryRaw(id)
      setLegs([])
    },
    chain,
    read,
    legs,
    setLegs,
    addLeg: (leg) => setLegs((prev) => [...prev, { id: `leg-${++legSeq}`, lots: 1, ...leg }]),
    positions,
    setPositions,
    page: route.page,
    tab: route.tab,
    go,
    sheet,
    setSheet,
    sheetTab,
    setSheetTab,
  }

  return <OptionsContext.Provider value={value}>{children}</OptionsContext.Provider>
}
