import { lazy, Suspense } from "react"
import { Spinner } from "@/components/ui/spinner"
import { FilterSelect, PillTabs } from "@/components/tv/controls"
import { ErrorBoundary } from "@/components/tv/ErrorBoundary"
import { EXPIRIES, UNDERLYINGS } from "@/data/mock"
import { num, pct, toneClass } from "@/lib/format"
import { cn } from "@/lib/utils"
import { useOptions, type PageId } from "./context"

// Each page is its own chunk, so opening Options doesn't download every chart up front.
const Overview = lazy(() => import("./pages/overview/Overview").then((m) => ({ default: m.Overview })))
const TodayPage = lazy(() => import("./pages/today/TodayPage").then((m) => ({ default: m.TodayPage })))
const ChainView = lazy(() => import("./pages/chain/ChainView").then((m) => ({ default: m.ChainView })))
const InsightsPage = lazy(() => import("./pages/insights/InsightsPage").then((m) => ({ default: m.InsightsPage })))
const StrategiesPage = lazy(() => import("./pages/strategies/StrategiesPage").then((m) => ({ default: m.StrategiesPage })))
const PaperPage = lazy(() => import("./pages/paper/PaperPage").then((m) => ({ default: m.PaperPage })))

const PAGES: { value: PageId; label: string }[] = [
  { value: "today", label: "Overview" },
  { value: "strategies", label: "Straddle & Strangle" },
  { value: "paper", label: "Paper Trading" },
]

/**
 * The Options page body — this is what mounts inside the main site's `.dash-main` column.
 * It owns no header, ticker, site nav, rail or P&L bar; the host provides those.
 */
export function OptionsWorkspace() {
  const { u, setSymbol, expiry, setExpiryId, read, page, tab, go } = useOptions()
  // Full views opened from an Overview panel keep "Overview" lit and show a way back.
  const deep = page === "insights" || (page === "today" && tab === "chart")
  const change = u.spot - u.prevClose

  return (
    <div className="ov-screen">
      {/* One toolbar: what you are looking at on the left, where you are in the middle, context on the right. */}
      <div className="flex min-h-10 shrink-0 flex-wrap items-center gap-x-3 gap-y-1 border-b border-border py-1">
        <FilterSelect
          label="Index"
          value={u.symbol}
          onChange={setSymbol}
          options={UNDERLYINGS.map((x) => ({ value: x.symbol, label: x.symbol, hint: x.name }))}
          className="font-semibold"
        />
        <span className="flex items-baseline gap-2">
          <span className="ui-mono text-[14px] font-semibold">{num(u.spot)}</span>
          <span className={cn("ui-mono text-[12px]", toneClass(change))}>{pct((change / u.prevClose) * 100)}</span>
        </span>
        <span className="hidden h-4 w-px bg-border md:block" />
        <nav aria-label="Options sections" className="max-w-full">
          <PillTabs label="Options sections" value={page === "insights" ? "today" : page} onChange={(p) => go(p)} options={PAGES} />
        </nav>
        {deep && (
          <button type="button" onClick={() => go("today")} className="text-[12px] text-secondary-text hover:text-foreground">
            ‹ Back to Overview
          </button>
        )}
        <span className="flex-1" />
        <span className="t-micro hidden items-center gap-3 xl:flex">
          <span title="India VIX: how jumpy the market expects to be">
            VIX <b className="ui-mono text-foreground">{num(read.vix, 1)}</b>
          </span>
          <span title={`IV rank ${read.ivRank}%: how dear option prices are compared with the past year`}>
            Options <b className="text-foreground">{read.ivRank < 35 ? "cheap" : read.ivRank > 65 ? "expensive" : "normal"}</b>
          </span>
        </span>
        <FilterSelect
          label="Expiry"
          prefix="Expiry"
          value={expiry.id}
          onChange={setExpiryId}
          options={EXPIRIES.map((e) => ({ value: e.id, label: e.label, hint: `${e.days} days` }))}
        />
      </div>

      {/* ov-tabbody: each page fades up as it mounts; switching pages swaps the child, so it animates every time. */}
      <div className="ov-page ov-tabbody">
        <ErrorBoundary key={`${page}-${u.symbol}`}>
          <Suspense fallback={<Spinner className="mx-auto my-16 size-5" />}>
            {page === "today" && (tab === "chart" ? <TodayPage /> : <Overview />)}
            {page === "chain" && <ChainView variant="page" />}
            {page === "insights" && <InsightsPage />}
            {page === "strategies" && <StrategiesPage />}
            {page === "paper" && <PaperPage />}
          </Suspense>
        </ErrorBoundary>
      </div>
    </div>
  )
}
