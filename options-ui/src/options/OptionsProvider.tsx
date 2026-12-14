import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react"
import { EXPIRIES, POSITIONS, UNDERLYINGS, buildChain, readMarket, type StrategyLeg } from "@/data/mock"
import { feed, isLiveFeed, liveChain, setActive, startLive, useLiveVersion } from "@/data/live"
import { engineIvRank, engineVix, startEngine, useEngineVersion } from "@/data/engine"
import { portfolioPositions, portfolioSignedIn, startPortfolio, usePortfolioVersion } from "@/data/portfolio"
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
  const [samplePositions, setPositions] = useState(POSITIONS)
  // With live data, paper positions are the signed-in user's REAL paper positions from
  // our portfolio (option contracts only); the sample positions are demo mode only.
  const pv = usePortfolioVersion()
  useEffect(() => startPortfolio(), [])
  const feedState = feed().state
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const positions = useMemo(() => (isLiveFeed() ? (portfolioSignedIn() ? portfolioPositions() : []) : samplePositions), [samplePositions, pv, feedState])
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

  // Live data (src/data/live.ts) updates the shared lists in place and bumps `live`;
  // fresh copies of u / expiry make every page's useMemo([u, expiry]) recompute.
  const live = useLiveVersion()
  useEffect(() => startLive(), [])
  // The Options engine (model call, VIX, IV rank, FII/DII), through /api/engine.
  const eng = useEngineVersion()
  useEffect(() => startEngine((sym) => UNDERLYINGS.find((x) => x.symbol === sym)?.spot ?? 0), [])
  const baseU = UNDERLYINGS.find((x) => x.symbol === symbol) ?? UNDERLYINGS[0]
  const baseExpiry = EXPIRIES.find((e) => e.id === expiryId) ?? EXPIRIES[0]
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const u = useMemo(() => ({ ...baseU }), [baseU, live])
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const expiry = useMemo(() => ({ ...baseExpiry }), [baseExpiry, live])
  // The selected expiry may not exist for another index (BANKNIFTY has monthlies only).
  useEffect(() => {
    if (baseU.symbol !== symbol) setSymbolRaw(baseU.symbol)
    if (baseExpiry.id !== expiryId) setExpiryRaw(baseExpiry.id)
  }, [baseU.symbol, symbol, baseExpiry.id, expiryId])
  useEffect(() => setActive(u.symbol, expiry.id), [u.symbol, expiry.id])
  const chain = useMemo(() => {
    const rows = liveChain(u.symbol, expiry.id)
    if (!rows) return buildChain(u, expiry)
    const atm = Math.round(u.spot / u.step) * u.step
    const core = rows.filter((r) => Math.abs(r.strike - atm) <= 12 * u.step)
    return core.length ? core : rows
  }, [u, expiry])
  const read = useMemo(() => {
    const r = readMarket(u, expiry, chain)
    const vix = engineVix()
    const rank = engineIvRank(u.symbol)
    return { ...r, ...(vix ? { vix } : {}), ...(rank ? { ivRank: rank.rank } : {}) }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [u, expiry, chain, eng])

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

  // Until the first live data (or the sample fallback) is in, show nothing rather than a
  // second of made-up prices that then jump to the real ones.
  if (feed().state === "loading")
    return (
      <div className="grid h-full min-h-[200px] place-items-center text-secondary-text" role="status">
        Connecting to live market data…
      </div>
    )
  return <OptionsContext.Provider value={value}>{children}</OptionsContext.Provider>
}
