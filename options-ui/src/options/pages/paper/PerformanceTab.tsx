import { useState } from "react"
import { ChevronDown } from "lucide-react"
import { FilterSelect, PillTabs } from "@/components/tv/controls"
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible"
import { inr, signedInr, toneClass } from "@/lib/format"
import { cn } from "@/lib/utils"
import { EXIT_LABELS, type ExitReason, type Trade } from "./data"
import { performance, type Period } from "./derive"
import { Help } from "./Help"
import { NO_FILTERS, type Filters } from "./history"
import { HistoryTable } from "./HistoryTable"
import { PerfChart, METRIC_LABELS, type Metric } from "./PerfCharts"
import { usePaper } from "./store"

type View = "charts" | "history"

const money = (n: number | null) => (n == null ? "—" : signedInr(n, 0))
const tone = (n: number | null) => (n == null ? undefined : n >= 0 ? ("up" as const) : ("down" as const))

const PERIODS: { value: Period; label: string }[] = [
  { value: "daily", label: "Daily" },
  { value: "weekly", label: "Weekly" },
  { value: "monthly", label: "Monthly" },
]

export function PerformanceTab() {
  const { closed } = usePaper()
  const [view, setView] = useState<View>("charts")
  const [metric, setMetric] = useState<Metric>("value")
  const [period, setPeriod] = useState<Period>("daily")
  const [filters, setFilters] = useState<Filters>(NO_FILTERS)
  const p = performance(closed)

  const byReason = (r: ExitReason) => {
    setFilters({ ...NO_FILTERS, reason: r })
    setView("history")
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex shrink-0 flex-wrap items-center gap-2 pb-3">
        <PillTabs<View>
          size="sm"
          label="Performance view"
          value={view}
          onChange={setView}
          options={[
            { value: "charts", label: "Charts" },
            { value: "history", label: "History" },
          ]}
        />
        {view === "charts" && (
          <>
            <FilterSelect<Metric>
              label="Show"
              value={metric}
              onChange={setMetric}
              options={(Object.keys(METRIC_LABELS) as Metric[]).map((m) => ({ value: m, label: METRIC_LABELS[m] }))}
            />
            <FilterSelect<Period> label="Period" value={period} onChange={setPeriod} options={PERIODS} />
          </>
        )}
      </div>

      {view === "charts" ? (
        <div className="grid min-h-0 flex-1 gap-x-6 gap-y-5 lg:grid-cols-[minmax(0,1fr)_280px]">
          <div className="flex min-h-0 flex-1 flex-col">
            <div className="flex min-h-0 flex-1 flex-col">
              <PerfChart closed={closed} period={period} metric={metric} />
            </div>
          </div>
          <aside className="ov-pane flex min-h-0 flex-col">
            <KeyRatios p={p} />
            <ExitReasons closed={closed} onPick={byReason} />
          </aside>
        </div>
      ) : (
        <HistoryTable filters={filters} onChange={setFilters} />
      )}
    </div>
  )
}

function KeyRatios({ p }: { p: ReturnType<typeof performance> }) {
  const trades = `from ${p.count} closed trade${p.count === 1 ? "" : "s"}`
  return (
    <div className="shrink-0">
      <p className="t-label mb-1">Key ratios</p>
      <div>
        <Ratio
          label="Profit factor"
          help="Money won divided by money lost. Above 1 means you are making money overall."
          value={p.profitFactor == null ? "—" : `${p.profitFactor.toFixed(2)}×`}
          tone={p.profitFactor == null ? undefined : p.profitFactor >= 1 ? "up" : "down"}
          sub={trades}
        />
        <Ratio
          label="Sharpe ratio"
          help="Return compared with how bumpy it was, on a yearly basis. Higher is steadier; above 1 is good."
          value={p.sharpe == null ? "—" : p.sharpe.toFixed(2)}
          sub={trades}
        />
        <Ratio label="Win rate" value={`${p.winRate.toFixed(0)}%`} sub={`${p.wins} wins, ${p.losses} losses`} />
        <Ratio label="Average win" value={money(p.avgWin)} tone={tone(p.avgWin)} />
        <Ratio label="Average loss" value={money(p.avgLoss)} tone={tone(p.avgLoss)} />
        <Ratio label="Biggest fall from peak" value={`${p.maxDrawdown.toFixed(2)}%`} sub="Closed trades only" />
        <Ratio label="All-time booked P&L" value={money(p.total)} tone={tone(p.total)} />
      </div>
      <Collapsible>
        <CollapsibleTrigger className="t-label group flex h-9 w-full items-center gap-1.5 text-secondary-text hover:text-foreground">
          More numbers <ChevronDown className="size-4 group-data-[state=open]:rotate-180" />
        </CollapsibleTrigger>
        <CollapsibleContent>
          <div>
            <Ratio label="Best trade" value={money(p.best)} tone={tone(p.best)} />
            <Ratio label="Worst trade" value={money(p.worst)} tone={tone(p.worst)} />
            <Ratio label="Longest winning run" value={String(p.maxWinRun)} />
            <Ratio label="Longest losing run" value={String(p.maxLossRun)} />
            <Ratio label="Average time in a trade" value={p.avgHold == null ? "—" : `${p.avgHold} min`} />
            <AutoManual />
          </div>
        </CollapsibleContent>
      </Collapsible>
    </div>
  )
}

function AutoManual() {
  const { closed } = usePaper()
  return (
    <>
      {(["ALGO", "MANUAL"] as const).map((s) => {
        const list = closed.filter((t) => t.source === s)
        const sum = list.reduce((a, t) => a + t.pnl, 0)
        return <Ratio key={s} label={s === "ALGO" ? "Auto-trade P&L" : "Manual P&L"} value={money(sum)} tone={tone(sum)} sub={`${list.length} trades`} />
      })}
    </>
  )
}

function Ratio({ label, value, sub, tone: t, help }: { label: string; value: string; sub?: string; tone?: "up" | "down"; help?: string }) {
  return (
    <div className="flex items-baseline justify-between gap-3 border-b border-border py-2">
      <div className="min-w-0">
        <span className="t-micro flex items-center gap-1">
          {label}
          {help && <Help label={label} text={help} />}
        </span>
        {sub && <span className="t-micro mt-0.5 block font-normal">{sub}</span>}
      </div>
      <span className={cn("ui-mono shrink-0 text-[14px] font-semibold", t === "up" && "ui-text-green", t === "down" && "ui-text-red")}>{value}</span>
    </div>
  )
}

function ExitReasons({ closed, onPick }: { closed: Trade[]; onPick: (r: ExitReason) => void }) {
  const groups = new Map<ExitReason, { count: number; pnl: number }>()
  for (const t of closed) {
    const g = groups.get(t.reason) ?? { count: 0, pnl: 0 }
    g.count += 1
    g.pnl += t.pnl
    groups.set(t.reason, g)
  }
  const rows = [...groups].sort((a, b) => b[1].count - a[1].count)
  const max = Math.max(1, ...rows.map((r) => Math.abs(r[1].pnl)))
  return (
    <div className="mt-4 shrink-0">
      <p className="t-label mb-1">Why trades closed</p>
      {rows.length ? (
        <ul>
          {rows.map(([reason, g]) => (
            <li key={reason} className="border-b border-border last:border-0">
              <button
                type="button"
                onClick={() => onPick(reason)}
                title={`${EXIT_LABELS[reason].help} Select to see these trades.`}
                className="block w-full py-2 text-left hover:bg-[var(--row-hover)]"
              >
                <span className="flex items-baseline justify-between gap-3">
                  <span className="t-label truncate">
                    {EXIT_LABELS[reason].label} <span className="t-micro font-normal">{g.count}×</span>
                  </span>
                  <span className={cn("ui-mono shrink-0 text-[13px] font-semibold", toneClass(g.pnl))} title={inr(g.pnl, 0)}>
                    {signedInr(g.pnl, 0)}
                  </span>
                </span>
                <span className="mt-1.5 block h-1 rounded-full bg-[var(--bg-elevated)]" aria-hidden>
                  <span className={cn("block h-full rounded-full", g.pnl >= 0 ? "bg-up" : "bg-down")} style={{ width: `${(Math.abs(g.pnl) / max) * 100}%` }} />
                </span>
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="t-body py-4 text-center text-secondary-text">No closed trades yet.</p>
      )}
    </div>
  )
}
