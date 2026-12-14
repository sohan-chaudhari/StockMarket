import { useEffect, useState } from "react"
import { isLiveFeed } from "@/data/live"
import { portfolioClosed, portfolioPositions, portfolioSignedIn, usePortfolioVersion } from "@/data/portfolio"
import { Plus } from "lucide-react"
import { PillTabs } from "@/components/tv/controls"
import { Signal } from "@/components/tv/layout"
import { Button } from "@/components/ui/button"
import { inr, signedInr } from "@/lib/format"
import { cn } from "@/lib/utils"
import { useOptions } from "@/options/context"
import { AutoTradeTab } from "./AutoTradeTab"
import { autoStatus, buildChecks } from "./checks"
import { account } from "./derive"
import { NewOrderSheet } from "./NewOrderSheet"
import { PerformanceTab } from "./PerformanceTab"
import { PositionsTab } from "./PositionsTab"
import { syncFromPortfolio, usePaper } from "./store"

type Tab = "positions" | "orders" | "performance" | "auto"

const TABS: { value: Tab; label: string }[] = [
  { value: "positions", label: "Positions" },
  { value: "orders", label: "Orders" },
  { value: "performance", label: "Performance" },
  { value: "auto", label: "Auto-Trade" },
]

const sign = (n: number) => (n >= 0 ? ("up" as const) : ("down" as const))
const toneText = { up: "ui-text-green", down: "ui-text-red" } as const

export function PaperPage() {
  const { tab, go, positions } = useOptions()
  const state = usePaper()
  // Live: show the signed-in user's real option trades from our portfolio.
  const pv = usePortfolioVersion()
  useEffect(() => {
    if (isLiveFeed() && portfolioSignedIn()) syncFromPortfolio(portfolioPositions(), portfolioClosed())
  }, [pv])
  const [ordering, setOrdering] = useState(false)
  const active: Tab = TABS.some((t) => t.value === tab) ? (tab as Tab) : "positions"
  const a = account(positions, state.closed)
  const status = autoStatus(buildChecks(state, positions))

  const stats: { label: string; value: string; tone?: "up" | "down"; title: string }[] = [
    { label: "Balance", value: inr(a.available, 0), title: a.blocked > 0 ? `${inr(a.blocked, 0)} held in open trades` : "Money you can still use" },
    { label: "Today", value: signedInr(a.today, 0), tone: sign(a.today), title: "Booked profit or loss today, 10 Dec" },
    { label: "Open P&L", value: signedInr(a.unrealised, 0), tone: sign(a.unrealised), title: `${positions.length} open position${positions.length === 1 ? "" : "s"}` },
    { label: "Win rate", value: `${a.winRate.toFixed(0)}%`, title: `${a.wins} wins, ${a.losses} losses` },
  ]

  return (
    <div className="ov-page @container">
      <header className="flex shrink-0 flex-wrap items-center gap-x-5 gap-y-2 border-b border-border py-2">
        <PillTabs<Tab> size="sm" label="Paper trading views" value={active} onChange={(t) => go("paper", t)} options={TABS} />
        <span className="t-micro">Practice money</span>
        <dl className="flex flex-wrap items-baseline gap-x-5 gap-y-1">
          {stats.map((s) => (
            <div key={s.label} className="flex items-baseline gap-1.5" title={s.title}>
              <dt className="t-micro">{s.label}</dt>
              <dd className={cn("ui-mono text-[14px] font-semibold", s.tone && toneText[s.tone])}>{s.value}</dd>
            </div>
          ))}
        </dl>
        <div className="ml-auto flex flex-wrap items-center gap-3">
          <Signal tone={status.tone}>{status.label}</Signal>
          {active !== "auto" && (
            <Button variant="link" size="sm" className="h-7 px-0 text-[var(--brand-highlight)]" onClick={() => go("paper", "auto")}>
              See why
            </Button>
          )}
          <Button variant="buy" size="sm" onClick={() => setOrdering(true)}>
            <Plus /> New order
          </Button>
        </div>
      </header>

      <div className="ov-tabbody flex min-h-0 flex-1 flex-col pt-3">
        {active === "positions" && <PositionsTab view="positions" onNewOrder={() => setOrdering(true)} />}
        {active === "orders" && <PositionsTab view="orders" onNewOrder={() => setOrdering(true)} />}
        {active === "performance" && <PerformanceTab />}
        {active === "auto" && <AutoTradeTab />}
      </div>

      <NewOrderSheet open={ordering} onOpenChange={setOrdering} />
    </div>
  )
}
