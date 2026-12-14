import { Button } from "@/components/ui/button"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import type { Position } from "@/data/mock"
import { num, signed, signedInr, toneClass } from "@/lib/format"
import { cn } from "@/lib/utils"
import { Term } from "@/options/Term"
import { netGreeks, type GreekRow } from "./derive"
import { Help } from "./Help"

/** Slim one-line risk summary under the open positions. The per-index table sits behind "By index". */
export function RiskLine({ positions }: { positions: Position[] }) {
  const rows = netGreeks(positions)
  if (!rows.length) return null
  const sum = (k: "perPercent" | "theta" | "vega") => rows.reduce((a, r) => a + r[k], 0)
  const items = [
    { label: "If index +1%", v: sum("perPercent"), title: "Roughly, from direction alone" },
    { label: "Each day", v: sum("theta"), title: "Time value gained or lost each day" },
    { label: "If vol +1 pt", v: sum("vega"), title: "Option prices getting dearer or cheaper" },
  ]
  return (
    <div className="flex shrink-0 flex-wrap items-center gap-x-5 gap-y-1 border-t border-border py-2">
      <span className="t-label">Risk</span>
      {items.map((it) => (
        <span key={it.label} className="flex items-baseline gap-1.5" title={it.title}>
          <span className="t-micro">{it.label}</span>
          <b className={cn("ui-mono text-[13px] font-semibold", toneClass(it.v))}>{signedInr(it.v, 0)}</b>
        </span>
      ))}
      <Popover>
        <PopoverTrigger asChild>
          <Button variant="link" size="sm" className="ml-auto h-7 px-0 text-[var(--brand-highlight)]">
            By index
          </Button>
        </PopoverTrigger>
        <PopoverContent align="end" className="z-[100] w-[min(460px,calc(100vw-2rem))] p-3">
          <GreeksTable rows={rows} />
        </PopoverContent>
      </Popover>
    </div>
  )
}

function GreeksTable({ rows }: { rows: GreekRow[] }) {
  return (
    <div className="ui-scroll overflow-x-auto">
      <table className="w-full min-w-[420px] border-collapse text-[13px]" aria-label="Net greeks by index">
        <thead>
          <tr className="t-micro h-8 border-b border-border text-right">
            <th className="px-2 text-left font-medium">Index</th>
            <th className="px-2 font-medium">
              <Term k="Delta" />
            </th>
            <th className="px-2 font-medium">
              <span className="inline-flex items-center gap-1">
                Gamma <Help label="Gamma" text="How quickly delta changes when the index moves. Large numbers mean your risk can change fast." />
              </span>
            </th>
            <th className="px-2 font-medium">
              <Term k="Theta">Theta ₹/day</Term>
            </th>
            <th className="px-2 font-medium">
              <span className="inline-flex items-center gap-1">
                Vega ₹/point <Help label="Vega" text="How much your positions gain or lose when implied volatility moves by one point." />
              </span>
            </th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.symbol} className="ui-mono h-9 border-b border-border text-right">
              <td className="px-2 text-left">{r.symbol}</td>
              <td className="px-2">{signed(r.delta, 1)}</td>
              <td className="px-2">{num(r.gamma, 3)}</td>
              <td className={cn("px-2", toneClass(r.theta))}>{signed(r.theta, 0)}</td>
              <td className={cn("px-2", toneClass(r.vega))}>{signed(r.vega, 0)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}
