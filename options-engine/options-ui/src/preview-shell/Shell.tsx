/**
 * PREVIEW-ONLY replica of the main LEVERAGE site chrome (header, ticker tape, nav,
 * Watchlist/Top Movers side panel, tool rail, P&L bar, footer), built from
 * UI_RULEBOOK §6, §7, §11 and the live-site screenshots.
 *
 * It exists only so the Options workspace can be judged in context.
 * The main site already ships this chrome — do NOT port this folder there.
 */
import { useEffect, useState, type ReactNode } from "react"
import { AlarmClock, ArrowLeftRight, Bell, Bookmark, CalendarDays, ChevronUp, ChevronsUpDown, PanelRight, Search } from "lucide-react"
import { Kbd } from "@/components/ui/kbd"
import { Switch } from "@/components/ui/switch"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { positionPnl } from "@/data/mock"
import { num, pct, signed, signedInr, toneClass } from "@/lib/format"
import { useOptions } from "@/options/context"
import { setPaper, usePaper } from "@/options/pages/paper/store"
import { RailSheet } from "@/options/panels/RailSheet"
import { cn } from "@/lib/utils"

const TICKER = [
  ["NIFTY 50", 24736.32, 0.79],
  ["SENSEX", 81402.15, 0.71],
  ["BANKNIFTY", 52890.15, 0.72],
  ["FINNIFTY", 24312.8, 0.51],
  ["MIDCAP", 57420.55, -0.3],
  ["TCS", 4186.4, 2.3],
  ["INFY", 1924.8, 2.4],
  ["HCLTECH", 1872.3, 1.51],
  ["HDFCBANK", 1784.25, 1.59],
  ["ICICIBANK", 1318.9, 2.15],
  ["SBIN", 842.6, 1.02],
  ["KOTAKBANK", 1768.4, -1.36],
  ["RELIANCE", 1294.5, 1.22],
] as const

const WATCH = [
  ["COFORGE", 2248.12, 126.12, 5.94],
  ["DIXON", 13549.84, 764.84, 5.98],
  ["INFY", 1940.17, 60.57, 3.22],
  ["CDSL", 1679.68, 67.48, 4.19],
] as const

const MOVERS = [
  ["DIXON", 13549.84, 764.84, 5.98],
  ["COFORGE", 2248.12, 126.12, 5.94],
  ["CDSL", 1679.68, 67.48, 4.19],
  ["INFY", 1940.17, 60.57, 3.22],
  ["ICICIBANK", 1322.49, 31.29, 2.42],
  ["M&M", 3050.5, 72.1, 2.42],
  ["LT", 3684.2, 71.4, 1.98],
] as const

const NAV = ["Home", "Stocks", "Market", "Options", "MF", "Portfolio", "News"]

function useIstClock() {
  const [now, setNow] = useState(() => new Date())
  useEffect(() => {
    const t = setInterval(() => setNow(new Date()), 30_000)
    return () => clearInterval(t)
  }, [])
  return now.toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit", hour12: false, timeZone: "Asia/Kolkata" })
}

function Header() {
  const time = useIstClock()
  return (
    <header className="sticky top-0 z-[90] flex h-[var(--header-h)] items-center gap-4 border-b border-border bg-background px-5">
      <img src="/Leverage_Horizontal_White.svg" alt="LEVERAGE" className="-ml-3 h-[44px] w-auto" />
      <div className="mx-auto hidden h-9 w-full max-w-[460px] items-center md:flex gap-2 rounded-[var(--radius-md)] border border-[var(--border-strong)] px-3 text-secondary-text">
        <Search className="size-4" />
        <span className="t-body flex-1 truncate text-[13px] text-[var(--text-muted)]">Search stocks, indices, mutual funds...</span>
        <Kbd>Ctrl K</Kbd>
      </div>
      <div className="flex items-center gap-4">
        <span className="t-label hidden items-center gap-2 text-secondary-text md:flex">
          <span className="ui-signal" data-tone="watch">MARKET CLOSED</span>
          <span className="h-4 w-px bg-border" />
          <span className="ui-mono">{time} IST</span>
        </span>
        <span className="relative">
          <Bell className="size-[18px] text-secondary-text" />
          <span className="absolute -top-0.5 -right-0.5 size-1.5 rounded-full bg-[var(--market-red)]" />
        </span>
        <span className="flex h-9 items-center gap-2 rounded-[var(--radius-md)] bg-[var(--bg-elevated)] px-3">
          <span className="ui-mono text-[13px] font-semibold">₹9,23,396</span>
          <span className="t-label text-[12px]">SC</span>
        </span>
      </div>
    </header>
  )
}

function TickerTape() {
  const items = [...TICKER, ...TICKER]
  return (
    <div className="group sticky top-[var(--header-h)] z-[75] flex h-[var(--ticker-h)] items-center overflow-hidden border-b border-border bg-background">
      <div className="flex w-max animate-[lv-marquee_60s_linear_infinite] group-hover:[animation-play-state:paused]">
        {items.map(([s, p, c], i) => (
          <span key={i} className="flex items-center gap-2 border-r border-border px-4 text-[12px]">
            <span className="t-label text-[12px] font-semibold">{s}</span>
            <span className="ui-mono text-secondary-text">{num(p)}</span>
            <span className={cn("ui-mono", toneClass(c))}>
              {c >= 0 ? "▲" : "▼"}
              {pct(c)}
            </span>
          </span>
        ))}
      </div>
    </div>
  )
}

function NavRow() {
  return (
    <nav className="ui-scroll flex h-[var(--nav-h)] items-end gap-6 overflow-x-auto border-b border-border px-5">
      {NAV.map((n) => (
        <span
          key={n}
          className={cn(
            "t-label flex h-full items-center border-b-2 border-transparent text-[13px] font-semibold tracking-wide uppercase",
            n === "Options" ? "border-foreground text-foreground" : "text-secondary-text",
          )}
        >
          {n}
        </span>
      ))}
    </nav>
  )
}

function QuoteTable({ rows }: { rows: readonly (readonly [string, number, number, number])[] }) {
  return (
    <table className="w-full border-collapse text-[13px]">
      <thead>
        <tr className="t-micro h-7 border-b border-border">
          <th className="text-left font-medium">Symbol</th>
          <th className="text-right font-medium">Last</th>
          <th className="text-right font-medium">Chg</th>
          <th className="pr-6 text-right font-medium">Chg%</th>
        </tr>
      </thead>
      <tbody>
        {rows.map(([s, p, c, cp]) => (
          <tr key={s} className="h-[38px] border-b border-border">
            <td>
              <span className="flex items-center gap-2">
                <span className="grid size-6 place-items-center rounded-[var(--radius-sm)] border border-border text-[11px] font-semibold">{s[0]}</span>
                <span className="t-label font-semibold">{s}</span>
              </span>
            </td>
            <td className="ui-mono text-right font-semibold">{num(p)}</td>
            <td className={cn("ui-mono text-right", toneClass(c))}>{signed(c)}</td>
            <td className={cn("ui-mono relative pr-6 text-right", toneClass(cp))}>
              {pct(cp)}
              <Bookmark className="absolute top-1/2 right-0 size-3.5 -translate-y-1/2 fill-current text-foreground" />
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  )
}

function SidePanel() {
  return (
    <aside className="ui-scroll sticky top-[calc(var(--header-h)+var(--ticker-h))] hidden h-[calc(100svh-var(--header-h)-var(--ticker-h)-var(--nav-h)-var(--pnl-bar-h))] w-[var(--side-w)] shrink-0 flex-col overflow-y-auto border-l border-border px-5 xl:flex">
      <div className="py-4">
        <h3 className="t-h3">
          Watchlist <span className="t-micro ml-1">8</span>
        </h3>
        <div className="mt-2">
          <QuoteTable rows={WATCH} />
        </div>
      </div>
      <div className="border-t border-border py-4">
        <div className="flex items-center justify-between">
          <h3 className="t-h3">Top Movers</h3>
          <span className="t-label flex h-[var(--ctl-h-md)] items-center gap-1 rounded-[var(--ctl-radius)] border border-[var(--border-strong)] px-3 text-[12px]">
            All Cap <ChevronsUpDown className="size-3.5" />
          </span>
        </div>
        <div className="mt-3 flex gap-1">
          {["Gainers", "Losers", "Volume"].map((t, i) => (
            <span key={t} className={cn("t-label rounded-[var(--radius-sm)] px-3 py-1.5 text-[12px]", i === 0 ? "bg-[var(--bg-elevated)] text-foreground" : "text-secondary-text")}>
              {t}
            </span>
          ))}
        </div>
        <div className="mt-2">
          <QuoteTable rows={MOVERS} />
        </div>
      </div>
    </aside>
  )
}

/** Options panel glyph: an option chain — calls | strike column | puts, with the price line across. Monochrome. */
function OptionsGlyph() {
  return (
    <svg viewBox="0 0 20 20" className="size-[18px]" fill="none" stroke="currentColor" strokeLinecap="round" aria-hidden="true">
      <rect x="2" y="2.5" width="16" height="15" rx="2.5" strokeWidth="1.4" />
      <rect x="8" y="2.5" width="4" height="15" fill="currentColor" fillOpacity=".22" stroke="none" />
      <path d="M8 2.5v15M12 2.5v15" strokeWidth="1.1" />
      <path d="M4 6h2.2M13.8 6H16M4 8.5h2.2M13.8 8.5H16M4 13h2.2M13.8 13H16M4 15.5h2.2M13.8 15.5H16" strokeWidth="1.2" opacity=".75" />
      <path d="M2 10.75h16" strokeWidth="1.6" />
    </svg>
  )
}

function RailButton({ label, children, pressed, onClick }: { label: string; children: ReactNode; pressed?: boolean; onClick?: () => void }) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          aria-label={label}
          aria-pressed={pressed}
          onClick={onClick}
          className="grid size-[34px] place-items-center rounded-[var(--radius-sm)] text-secondary-text hover:bg-[var(--bg-elevated)] hover:text-foreground aria-pressed:bg-foreground aria-pressed:text-[var(--text-inverse)]"
        >
          {children}
        </button>
      </TooltipTrigger>
      <TooltipContent side="left" className="z-[140]">
        {label}
      </TooltipContent>
    </Tooltip>
  )
}

function Rail({ watch, onWatch }: { watch: boolean; onWatch: () => void }) {
  const { sheet, setSheet } = useOptions()
  const toggle = (id: "chain" | "calendar") => setSheet(sheet === id ? null : id)
  return (
    <aside className="sticky top-[calc(var(--header-h)+var(--ticker-h))] z-[68] hidden h-[calc(100svh-var(--header-h)-var(--ticker-h)-var(--nav-h)-var(--pnl-bar-h))] w-[var(--rail-w)] shrink-0 flex-col items-center justify-between border-l border-border bg-background py-2 md:flex">
      <div className="flex flex-col gap-2">
        <RailButton label="Watchlist" pressed={watch} onClick={onWatch}>
          <PanelRight className="size-4" />
        </RailButton>
        <RailButton label="Calendar" pressed={sheet === "calendar"} onClick={() => toggle("calendar")}>
          <CalendarDays className="size-4" />
        </RailButton>
        <RailButton label="Alerts">
          <AlarmClock className="size-4" />
        </RailButton>
      </div>
      <div className="flex flex-col gap-2">
        <RailButton label="Quick Trade">
          <ArrowLeftRight className="size-4" />
        </RailButton>
        <RailButton label="Options panel" pressed={sheet === "chain"} onClick={() => toggle("chain")}>
          <OptionsGlyph />
        </RailButton>
      </div>
    </aside>
  )
}

function PnlBar() {
  const { positions, go } = useOptions()
  const { config } = usePaper()
  const total = positions.reduce((a, p) => a + positionPnl(p).pnl, 0)
  return (
    <div className="fixed inset-x-0 bottom-0 z-[70] flex h-[var(--pnl-bar-h)] items-center justify-between border-t border-border px-5 [backdrop-filter:var(--glass-filter)] [background:var(--glass-bg)]">
      <span className="flex items-center gap-2 text-[12px]">
        <span className="text-secondary-text">Unrealized P&amp;L</span>
        <span className={cn("ui-mono text-[13px] font-semibold", toneClass(total))}>{signedInr(total)}</span>
        <span className="hidden text-[11px] text-faint sm:inline">· {positions.length} open</span>
      </span>
      <span className="hidden text-[11px] text-[var(--text-muted)] lg:inline">Educational simulation only · Not SEBI-registered investment advice</span>
      <span className="flex items-center gap-2">
        <Switch size="sm" checked={config.auto_execute_enabled} onCheckedChange={(on) => setPaper((s) => ({ config: { ...s.config, auto_execute_enabled: on } }))} aria-label="Auto-trade" />
        <span className="text-[12px]">Auto-trade</span>
        <button type="button" aria-label="Open paper trading" onClick={() => go("paper")} className="grid size-6 place-items-center rounded-full border border-[var(--border-strong)] hover:bg-[var(--bg-elevated)]">
          <ChevronUp className="size-3.5" />
        </button>
      </span>
    </div>
  )
}

export function Shell({ children }: { children: ReactNode }) {
  const [watch, setWatch] = useState(false)
  return (
    <div className="min-h-svh bg-background pb-[var(--pnl-bar-h)]">
      <Header />
      <TickerTape />
      <NavRow />
      <main className="flex items-start">
        <div className="min-w-0 flex-1 px-2">{children}</div>
        <RailSheet />
        {watch && <SidePanel />}
        <Rail watch={watch} onWatch={() => setWatch((v) => !v)} />
      </main>
      <PnlBar />
    </div>
  )
}
