import { Fragment, useMemo, useState } from "react"
import { FilterMulti, FilterSelect, MiniToggle } from "@/components/tv/controls"
import type { ChainRow, Expiry, OptType, Underlying } from "@/data/mock"
import { int, num, oiShort } from "@/lib/format"
import { cn } from "@/lib/utils"
import { Term } from "../../Term"
import { around, atmOf, expiryById, expiryOptions, fullChain, legOf, shortDate } from "./data"
import type { ShowInChain, StrikeRange } from "./types"

type Metric = "volume" | "oi"
const NAME: Record<Metric, string> = { volume: "Volume", oi: "Open interest" }
const ROW = "h-[22px]"

export function Heatmap({ u, defaultExpiries, onShow }: { u: Underlying; defaultExpiries: number; onShow: ShowInChain }) {
  const [metric, setMetric] = useState<Metric>("volume")
  const [range, setRange] = useState<Exclude<StrikeRange, "all">>("10")
  const [ids, setIds] = useState(() => expiryOptions().slice(0, defaultExpiries).map((o) => o.value))

  const columns = useMemo(
    () => ids.map((id) => ({ expiry: expiryById(id), byStrike: new Map(around(u, fullChain(u, expiryById(id)), Number(range)).map((r) => [r.strike, r])) })),
    [u, ids, range],
  )
  const strikes = [...columns[0].byStrike.keys()]
  // Calls and puts share one scale so intensities are comparable across the grid.
  const sideValues = (type: OptType) => columns.flatMap((c) => [...c.byStrike.values()].map((r) => legOf(r, type)[metric]))
  const maxCE = Math.max(0, ...sideValues("CE"))
  const maxPE = Math.max(0, ...sideValues("PE"))
  const max = Math.max(1, maxCE, maxPE)
  const total = (rows: Map<number, ChainRow>, type: OptType) => [...rows.values()].reduce((s, r) => s + legOf(r, type)[metric], 0)
  // Nearest expiry sits next to the strike column on both sides.
  const callColumns = [...columns].reverse()
  const spotBefore = strikes.find((k) => k > u.spot)
  const atm = atmOf(u)

  const cell = (strike: number, type: OptType, expiry: Expiry, row: ChainRow) => {
    const value = legOf(row, type)[metric]
    // Perceptual (sqrt) scale keeps the smallest non-zero values visible.
    const pct = 8 + 62 * Math.sqrt(value / max)
    const isMax = value > 0 && value === (type === "CE" ? maxCE : maxPE)
    const color = type === "CE" ? "var(--oi-call)" : "var(--oi-put)"
    return (
      <td key={`${type}-${expiry.id}`} className={cn("border-r border-[var(--bg-canvas)] p-0", strike === atm && "border-y border-[var(--border-strong)]")}>
        <button
          type="button"
          onClick={() => onShow(expiry.id, strike, type)}
          aria-label={`${int(strike)} ${type} ${shortDate(expiry)}: ${NAME[metric]} ${oiShort(value)}. Show in chain`}
          title={`${NAME[metric]} ${int(value)}`}
          className={cn(
            "block h-[22px] w-full min-w-[46px] px-1.5 text-right text-[11px] tabular-nums hover:ring-1 hover:ring-foreground/60 hover:ring-inset focus-visible:ring-1 focus-visible:ring-foreground focus-visible:ring-inset",
            isMax && "font-semibold",
            pct > 40 ? "text-[var(--text-primary)]" : "text-[var(--text-secondary)]",
          )}
          style={{ background: `color-mix(in oklab, ${color} ${pct.toFixed(1)}%, transparent)` }}
        >
          {oiShort(value)}
        </button>
      </td>
    )
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex h-8 shrink-0 items-center gap-2">
        <MiniToggle
          label="Colour by"
          value={metric}
          onChange={setMetric}
          options={[
            { value: "volume", label: "Volume" },
            { value: "oi", label: "OI" },
          ]}
        />
        <FilterMulti label="Expirations" values={ids} onChange={setIds} options={expiryOptions()} summary={ids.length === 1 ? shortDate(expiryById(ids[0])) : `${ids.length} expiries`} />
        <FilterSelect
          label="Strikes shown"
          value={range}
          onChange={setRange}
          options={[
            { value: "6", label: "±6" },
            { value: "10", label: "±10" },
            { value: "15", label: "±15" },
          ]}
        />
      </div>
      <div
        className="ui-scroll min-h-0 flex-1 overflow-auto border-y border-border"
        title="Blue = calls, amber = puts. Click a cell to open that strike in the chain. OI shows open positions; volume shows today's trading."
      >
        <table className="ui-mono w-full border-collapse text-[11px]" aria-label={`${NAME[metric]} by strike and expiry`}>
          <thead className="sticky top-0 z-[2] bg-background">
            <tr className={cn(ROW, "t-micro")}>
              <th colSpan={columns.length} className="px-1.5 text-left font-semibold text-[var(--oi-call)]">
                Calls
              </th>
              <th />
              <th colSpan={columns.length} className="px-1.5 text-right font-semibold text-[var(--oi-put)]">
                Puts
              </th>
            </tr>
            <tr className={cn(ROW, "t-micro border-b border-border")}>
              {callColumns.map((c) => (
                <th key={`ce-${c.expiry.id}`} className="px-1.5 text-right font-medium whitespace-nowrap">
                  {shortDate(c.expiry)}
                </th>
              ))}
              <th className="sticky left-0 z-[3] bg-background px-1.5 text-center font-medium">
                <Term k="Strike" />
              </th>
              {columns.map((c) => (
                <th key={`pe-${c.expiry.id}`} className="px-1.5 text-left font-medium whitespace-nowrap">
                  {shortDate(c.expiry)}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {strikes.map((strike) => (
              <Fragment key={strike}>
                {strike === spotBefore && (
                  <tr aria-label={`${u.symbol} is at ${num(u.spot)}`}>
                    <td colSpan={columns.length * 2 + 1} className="p-0">
                      <div className="flex h-4 items-center">
                        <span className="h-px flex-1 bg-foreground/40" />
                        <span className="rounded-[var(--radius-pill)] bg-foreground px-2 text-[10px] leading-4 font-semibold whitespace-nowrap text-[var(--text-inverse)]">
                          {u.symbol} {num(u.spot)}
                        </span>
                        <span className="h-px flex-1 bg-foreground/40" />
                      </div>
                    </td>
                  </tr>
                )}
                <tr className="border-b border-[var(--bg-canvas)]">
                  {callColumns.map((c) => cell(strike, "CE", c.expiry, c.byStrike.get(strike)!))}
                  <th
                    scope="row"
                    className={cn(
                      "sticky left-0 z-[1] min-w-[56px] border-x border-border bg-[var(--bg-muted)] px-1.5 text-center whitespace-nowrap",
                      strike === atm ? "border-y border-[var(--border-strong)] font-bold text-warn" : "font-semibold",
                    )}
                  >
                    {int(strike)}
                  </th>
                  {columns.map((c) => cell(strike, "PE", c.expiry, c.byStrike.get(strike)!))}
                </tr>
              </Fragment>
            ))}
          </tbody>
          <tfoot className="sticky bottom-0 z-[2] bg-background">
            <tr className={cn(ROW, "border-t border-border font-semibold")}>
              {callColumns.map((c) => (
                <td key={`ce-${c.expiry.id}`} className="px-1.5 text-right tabular-nums">
                  {oiShort(total(c.byStrike, "CE"))}
                </td>
              ))}
              <th scope="row" className="t-micro px-1.5 text-center">
                Total
              </th>
              {columns.map((c) => (
                <td key={`pe-${c.expiry.id}`} className="px-1.5 text-left tabular-nums">
                  {oiShort(total(c.byStrike, "PE"))}
                </td>
              ))}
            </tr>
          </tfoot>
        </table>
      </div>
    </div>
  )
}
