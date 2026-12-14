import type { ReactNode } from "react"
import { X } from "lucide-react"
import { PillTabs } from "@/components/tv/controls"
import { Button } from "@/components/ui/button"
import type { ChainRow, Expiry, OptType, Side, Underlying } from "@/data/mock"
import { inr, int, num, oiShort, pct, toneClass } from "@/lib/format"
import { Term } from "../../Term"
import { LIQUIDITY_TEXT, activity, intrinsic, legOf, liquidity, shortDate, spreadPct } from "./data"
import { GreekChart } from "./GreekChart"

function List({ title, rows }: { title: string; rows: [ReactNode, ReactNode][] }) {
  return (
    <div className="min-w-0">
      <h4 className="border-b border-border pb-1 text-[11px] font-semibold text-secondary-text">{title}</h4>
      <dl>
        {rows.map(([label, value], i) => (
          <div key={i} className="flex h-[22px] items-center justify-between gap-3 border-b border-border/60">
            <dt className="truncate text-[11px] text-secondary-text">{label}</dt>
            <dd className="ui-mono text-right text-[12px] font-medium whitespace-nowrap">{value}</dd>
          </div>
        ))}
      </dl>
    </div>
  )
}

/** The row-click panel: price, model values, other facts, a small curve and buy / sell. */
export function StrikeDetail({
  u,
  expiry,
  row,
  type,
  onType,
  onAdd,
  onBuilder,
  onClose,
}: {
  u: Underlying
  expiry: Expiry
  row: ChainRow
  type: OptType
  onType: (t: OptType) => void
  onAdd: (side: Side) => void
  onBuilder: () => void
  onClose: () => void
}) {
  const l = legOf(row, type)
  const value = intrinsic(type, u.spot, row.strike)
  const breakeven = type === "CE" ? row.strike + l.ltp : row.strike - l.ltp
  const distance = ((type === "CE" ? u.spot - row.strike : row.strike - u.spot) / u.spot) * 100
  const name = `${u.symbol} ${shortDate(expiry)} ${int(row.strike)} ${type}`

  return (
    <div className="@container px-2.5 py-2 text-left" role="region" aria-label={`Details for ${name}`}>
      <div className="mb-2 flex flex-wrap items-center gap-x-2.5 gap-y-1.5">
        <h3 className="ui-mono text-[13px] font-semibold">{name}</h3>
        <PillTabs
          size="sm"
          label="Call or put"
          value={type}
          onChange={onType}
          options={[
            { value: "CE", label: "Call" },
            { value: "PE", label: "Put" },
          ]}
        />
        <div className="ml-auto flex items-center gap-1.5">
          <Button size="xs" variant="buy" onClick={() => onAdd("BUY")}>
            Buy
          </Button>
          <Button size="xs" variant="sell" onClick={() => onAdd("SELL")}>
            Sell
          </Button>
          <Button size="xs" variant="outline" onClick={onBuilder}>
            Open builder
          </Button>
          <Button size="icon-xs" variant="ghost" aria-label="Close details" onClick={onClose}>
            <X />
          </Button>
        </div>
      </div>

      {/* facts across the top, the curve full width underneath, so nothing is squeezed at 100% zoom */}
      <div className="grid gap-x-5 gap-y-2 @min-[480px]:grid-cols-2 @min-[720px]:grid-cols-3">
        <List
          title="Price"
          rows={[
            [<Term k="LTP">Last price</Term>, <span>{num(l.ltp)} <span className={toneClass(l.chg)}>{pct(l.chgPct, 1)}</span></span>],
            ["Bid × Ask", `${num(l.bid)} × ${num(l.ask)}`],
            ["Spread", <span className={liquidity(l) === "good" ? "text-up" : liquidity(l) === "fair" ? "text-warn" : "text-down"}>{`${num(l.ask - l.bid)} (${num(spreadPct(l), 1)}%)`}</span>],
            ["1 lot costs", inr(l.ltp * u.lotSize, 0)],
          ]}
        />
        <List
          title="Greeks"
          rows={[
            [<Term k="IV" />, `${num(l.iv, 1)}%`],
            [<Term k="Delta" />, num(l.delta, 2)],
            [<Term k="Theta">Theta / day</Term>, <span className="text-down">{num(l.theta, 1)}</span>],
            ["Vega", num(l.vega, 1)],
          ]}
        />
        <List
          title="If you buy"
          rows={[
            [<Term k="Breakeven" />, int(breakeven)],
            ["Distance", `${num(Math.abs(distance), 2)}% ${distance >= 0 ? "ITM" : "OTM"}`],
            ["Time value", `${num(l.ltp - value)} of ${num(l.ltp)}`],
            ["Chance of ending ITM", `${num(Math.abs(l.delta) * 100, 0)}%`],
          ]}
        />
      </div>
      <div className="mt-2">
        <GreekChart u={u} expiry={expiry} strike={row.strike} type={type} leg={l} />
      </div>
      <p className="mt-1 text-[11px] text-secondary-text">
        Today: <span className="text-foreground">{activity(l)}</span> · <Term k="OI" /> {oiShort(l.oi)} ({l.oiChg >= 0 ? "+" : "-"}
        {oiShort(Math.abs(l.oiChg))}) · {LIQUIDITY_TEXT[liquidity(l)]}
      </p>
    </div>
  )
}
