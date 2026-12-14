import { type ReactNode } from "react"
import type { Leg, OptType } from "@/data/mock"
import { num, oiShort, pct, signed, toneClass } from "@/lib/format"
import { cn } from "@/lib/utils"
import { Term, type TermKey } from "../../Term"
import type { ColId } from "./types"

export interface CellContext {
  type: OptType
  maxOi: number
  /** Chg% has no column of its own, so show it under the price. */
  chgUnderPrice: boolean
  /** Heatmap mode: the cell is shaded, so skip the bar. */
  heat?: boolean
}

interface ChainColumn {
  label: string
  /** Name in the column picker. */
  menu: string
  term?: TermKey
  render: (l: Leg, ctx: CellContext) => ReactNode
}

function TwoLine({ main, sub, subClass }: { main: ReactNode; sub: ReactNode; subClass?: string }) {
  return (
    <span className="flex flex-col leading-tight">
      <span>{main}</span>
      <span className={cn("text-[10px] text-secondary-text", subClass)}>{sub}</span>
    </span>
  )
}

const signedOi = (n: number) => `${n >= 0 ? "+" : "-"}${oiShort(Math.abs(n))}`

export const COLUMNS: Record<ColId, ChainColumn> = {
  ltp: {
    label: "LTP",
    menu: "Last price (LTP)",
    term: "LTP",
    render: (l, c) => {
      const price = <span className="font-semibold text-foreground">{num(l.ltp)}</span>
      return c.chgUnderPrice ? <TwoLine main={price} sub={pct(l.chgPct, 1)} subClass={toneClass(l.chgPct)} /> : price
    },
  },
  chg: { label: "Chg%", menu: "Price change %", render: (l) => <span className={toneClass(l.chgPct)}>{pct(l.chgPct, 1)}</span> },
  delta: { label: "Delta", menu: "Delta", term: "Delta", render: (l) => num(l.delta, 2) },
  gamma: { label: "Gamma", menu: "Gamma", render: (l) => num(l.gamma, 4) },
  theta: { label: "Theta", menu: "Theta", term: "Theta", render: (l) => num(l.theta, 1) },
  vega: { label: "Vega", menu: "Vega", render: (l) => num(l.vega, 1) },
  volume: {
    label: "Volume",
    menu: "Volume (with vol / OI)",
    render: (l) => <TwoLine main={oiShort(l.volume)} sub={`${num(l.volume / Math.max(1, l.oi), 1)}× OI`} />,
  },
  oi: {
    label: "OI",
    menu: "Open interest",
    term: "OI",
    render: (l, c) =>
      c.heat ? (
        <span className="font-semibold text-foreground">{oiShort(l.oi)}</span>
      ) : (
      <span className="flex flex-col gap-[3px]">
        <span className={c.type === "CE" ? "text-[var(--oi-call)]" : "text-[var(--oi-put)]"}>{oiShort(l.oi)}</span>
        {/* bar grows out from the strike column: calls blue, puts amber */}
        <span className={cn("flex h-1 w-full min-w-14 rounded-full bg-[var(--bg-elevated)]", c.type === "CE" && "justify-end")}>
          <span
            className={cn("h-full rounded-full", c.type === "CE" ? "bg-[var(--oi-call)]" : "bg-[var(--oi-put)]")}
            style={{ width: `${Math.min(100, (l.oi / c.maxOi) * 100)}%` }}
          />
        </span>
      </span>
    ),
  },
  oichg: { label: "OI chg", menu: "OI change", term: "OI chg", render: (l) => <span className={toneClass(l.oiChg)}>{signedOi(l.oiChg)}</span> },
  iv: { label: "IV", menu: "Implied volatility", term: "IV", render: (l) => num(l.iv, 1) },
  bidask: {
    label: "Bid / Ask",
    menu: "Bid × Ask",
    render: (l) => (
      <span className="flex flex-col leading-tight" title={`Bid ${num(l.bid)} × Ask ${num(l.ask)} · spread ${signed(l.ask - l.bid)}`}>
        <span>{num(l.bid)}</span>
        <span className="text-[10px] text-secondary-text">{num(l.ask)}</span>
      </span>
    ),
  },
}

export function ColumnHeader({ id }: { id: ColId }) {
  const c = COLUMNS[id]
  return c.term ? <Term k={c.term}>{c.label}</Term> : c.label
}

/** Order from the strike column outwards. */
export const COLUMN_ORDER: ColId[] = ["ltp", "chg", "delta", "gamma", "theta", "vega", "volume", "oi", "oichg", "iv", "bidask"]

/** For each set, the box width (px) from which a column is shown automatically. */
const SET_WIDTHS: Record<"prices" | "greeks", Partial<Record<ColId, number>>> = {
  prices: { ltp: 0, oi: 0, chg: 560, volume: 700, bidask: 800, oichg: 960, iv: 1080 },
  greeks: { ltp: 0, delta: 0, iv: 520, theta: 620, gamma: 820, vega: 940 },
}

export function autoColumns(set: "prices" | "greeks", width: number) {
  const widths = SET_WIDTHS[set]
  return COLUMN_ORDER.filter((id) => {
    const min = widths[id]
    return min !== undefined && width >= min
  })
}
