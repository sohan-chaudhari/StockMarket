import { lazy, Suspense } from "react"
import { Spinner } from "@/components/ui/spinner"
import { FilterSelect, PillTabs } from "@/components/tv/controls"
import { ErrorBoundary } from "@/components/tv/ErrorBoundary"
import { EXPIRIES, UNDERLYINGS } from "@/data/mock"
import { feed, type Feed } from "@/data/live"
import { engineAvailable, engineFutures, engineIvRank, enginePcrSession, engineVix } from "@/data/engine"
import { portfolioSignedIn } from "@/data/portfolio"
import { noOiChange } from "@/data/live"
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

const timeIst = (ms: number) =>
  new Date(ms).toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false, timeZone: "Asia/Kolkata" })

/** Where the numbers come from: live backend data, a delayed snapshot, or built-in sample data. */
function FeedChip({ f }: { f: Feed }) {
  const missing = f.missing.length ? ` Not available yet (shown as 0): ${f.missing.join(", ")}.` : ""
  const view =
    f.state === "live"
      ? { dot: "bg-[var(--ui-green,#26a69a)]", text: `Live${f.updatedAt ? ` · ${timeIst(f.updatedAt)}` : ""}`, title: `Option chain from AngelOne via the LEVERAGE backend, refreshed every 20 s.${missing}` }
      : f.state === "stale"
        ? { dot: "bg-amber-500", text: `Delayed${f.updatedAt ? ` · ${timeIst(f.updatedAt)}` : ""}`, title: `Showing the last good option chain; the latest refresh failed${f.error ? ` (${f.error})` : ""}.${missing}` }
        : f.state === "loading"
          ? { dot: "bg-secondary-text animate-pulse", text: "Connecting…", title: "Loading live option data" }
          : { dot: "bg-secondary-text", text: "Sample data", title: `Live data unavailable${f.error ? ` (${f.error})` : ""}. Prices on this page are examples, not market data.` }
  return (
    <span className="t-micro inline-flex items-center gap-1.5 whitespace-nowrap" title={view.title} role="status">
      <span className={cn("inline-block size-1.5 rounded-full", view.dot)} />
      {view.text}
    </span>
  )
}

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
        <FeedChip f={feed()} />
        {/* VIX and IV rank come from the Options engine; with live data they show only once it answers */}
        <span className={cn("t-micro hidden items-center gap-3", (feed().state === "sample" || (engineVix() !== null && engineIvRank(u.symbol) !== null)) && "xl:flex")}>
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

      {/* While live data is on, say plainly which panels are still examples. */}
      {(feed().state === "live" || feed().state === "stale") && page !== "chain" && (
        <p className="t-micro border-b border-border py-1 text-secondary-text" role="note">
          <b className="text-foreground">Live:</b> {liveParts(u.symbol).live.join(", ")}.{" "}
          <b className="text-amber-500">Sample, not market data yet:</b> {liveParts(u.symbol).sample.join(", ")}.
        </p>
      )}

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

/** Which parts of the page are live right now (the engine needs the site login). */
function liveParts(symbol: string): { live: string[]; sample: string[] } {
  const live = ["index price & candles", "option chain", "Greeks", "OI", "PCR", "max pain", "floor/ceiling", "expected move", "current straddle prices"]
  const sample: string[] = []
  ;(noOiChange() ? sample : live).push("OI change")
  if (engineAvailable()) {
    live.push("model call & past calls", "VIX", "IV rank & IV history", "FII/DII cash and F&O", "options long/short by participant")
    const fut = engineFutures(symbol)
    ;(fut && fut.length > 1 ? live : sample).push(fut && fut.length > 1 ? "futures OI" : "futures OI until today's first readings")
  } else {
    sample.push("model call & past calls, IV rank, IV history, FII/DII, futures OI, long/short (log in to see the engine's data)")
  }
  const sess = engineAvailable() ? enginePcrSession(symbol) : null
  if (sess) live.push(sess.today ? "intraday PCR/OI/straddle (today)" : `intraday PCR/OI/straddle (last session, ${sess.label})`)
  else sample.push("intraday PCR/OI/straddle history until the engine saves readings")
  if (portfolioSignedIn()) live.push("paper trades (in your LEVERAGE portfolio)")
  else sample.push("paper trading (sign in: trades go into your portfolio)")
  sample.push("Auto-Trade (switched off)")
  return { live, sample }
}
