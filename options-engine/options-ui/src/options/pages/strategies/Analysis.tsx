import { useMemo } from "react"
import type { ColumnDef } from "@tanstack/react-table"
import { CircleHelp } from "lucide-react"
import { DataTable } from "@/components/tv/DataTable"
import { Signal, Stats } from "@/components/tv/layout"
import { Button } from "@/components/ui/button"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { int, inr, num, pct, signed, signedInr, toneClass } from "@/lib/format"
import { cn } from "@/lib/utils"
import { useOptions } from "@/options/context"
import { MonoNumbers, Term } from "@/options/Term"
import { dayLabel, netGreeks, pnlAt, type Analysis, type BuilderLeg } from "./math"
import type { WhatIf } from "./PayoffPanel"

/** The one plain sentence a new trader needs: where the money is made. */
export function winSentence(s: Analysis, symbol: string, when: string) {
  const where = s.zones.map(([lo, hi]) => {
    if (lo === 0 && hi === Infinity) return "wherever it closes"
    if (lo === 0) return `below ${int(hi)}`
    if (hi === Infinity) return `above ${int(lo)}`
    return `between ${int(lo)} and ${int(hi)}`
  })
  return where.length ? `You make money if ${symbol} closes ${where.join(" or ")} on ${when}.` : `This trade does not make money at any ${symbol} level on ${when}.`
}

export function lossSentence(s: Analysis) {
  return s.maxLoss === null ? "Your loss is not capped." : `The most you can lose is ${inr(Math.abs(Math.min(0, s.maxLoss)), 0)}.`
}

export function Answer({ text }: { text: string }) {
  return (
    <p className="truncate text-[12.5px] text-foreground" title={text}>
      <MonoNumbers text={text} />
    </p>
  )
}

function Figure({ label, value, tone }: { label: React.ReactNode; value: React.ReactNode; tone?: string }) {
  return (
    <div className="flex items-baseline gap-2 whitespace-nowrap">
      <dt className="text-[11px] text-secondary-text">{label}</dt>
      <dd className={cn("ui-mono text-[13px] font-semibold", tone)}>{value}</dd>
    </div>
  )
}

/** Max profit, max loss, breakeven and chance on one line, plus the two readouts for the what-if date and expiry. */
export function KeyNumbers({ analysis: a, dateName, onDate, atExpiry }: { analysis: Analysis; dateName: string; onDate: number; atExpiry: number }) {
  return (
    <dl className="flex flex-wrap items-baseline gap-x-4 gap-y-0.5">
      <Figure label="Max profit" value={a.maxProfit === null ? "Unlimited" : inr(a.maxProfit, 0)} tone="ui-text-green" />
      <Figure label="Max loss" value={a.maxLoss === null ? "Unlimited" : inr(a.maxLoss, 0)} tone="ui-text-red" />
      <Figure label={<Term k="Breakeven" />} value={a.breakevens.length ? a.breakevens.map((b) => int(b)).join(" · ") : "—"} />
      <Figure label={<Term k="Chance of profit" />} value={`${Math.round(a.pop * 100)}%`} />
      <Figure label={dateName} value={signedInr(onDate, 0)} tone={toneClass(onDate)} />
      <Figure label="At expiry" value={signedInr(atExpiry, 0)} tone={toneClass(atExpiry)} />
      {a.naked && <Signal tone="down">Loss not capped: add a hedge</Signal>}
    </dl>
  )
}

/** The details behind the numbers: premium, margin, reward to risk and how to read the chart. */
export function WhyPanel({ analysis: a, symbol, when }: { analysis: Analysis; symbol: string; when: string }) {
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button variant="ghost" size="sm" className="t-label gap-1.5 text-secondary-text">
          <CircleHelp /> Why?
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="z-[100] w-[340px] gap-3 text-[13px]">
        <p className="t-body text-foreground">
          <MonoNumbers text={`${winSentence(a, symbol, when)} ${lossSentence(a)}`} />
        </p>
        <dl className="ui-mono grid grid-cols-2 gap-x-4 gap-y-2">
          <div>
            <dt className="t-micro font-sans">{a.netPremium >= 0 ? "Premium received" : "Premium paid"}</dt>
            <dd>{inr(Math.abs(a.netPremium), 0)}</dd>
          </div>
          <div>
            <dt className="t-micro font-sans">Margin needed (est.)</dt>
            <dd>{inr(a.margin, 0)}</dd>
          </div>
          <div>
            <dt className="t-micro font-sans">Reward : risk</dt>
            <dd>{a.rewardRisk === null ? "—" : `${num(a.rewardRisk, 2)} : 1`}</dd>
          </div>
        </dl>
        <p className="t-micro">Solid line: result at expiry. Dashed line: value on the date you pick.</p>
        {a.naked && (
          <p className="ui-signal" data-tone="down">
            You are selling options without full protection, so the loss can be very large. Add a hedge to limit it.
          </p>
        )}
      </PopoverContent>
    </Popover>
  )
}

export function Greeks({ legs }: { legs: BuilderLeg[] }) {
  const { u, expiry } = useOptions()
  const g = netGreeks(legs, u, expiry)
  return (
    <div className="flex flex-col gap-3">
      <p className="t-micro">What happens to your money today if the index, the clock or volatility moves.</p>
      <Stats
        items={[
          { label: <Term k="Delta" />, value: signed(g.delta, 1), sub: "₹ for each 1 point rise" },
          { label: "Gamma", value: signed(g.gamma, 3), sub: "change in delta per point" },
          { label: <Term k="Theta" />, value: signedInr(g.theta, 0), sub: "per day of time passing", tone: g.theta >= 0 ? "up" : "down" },
          { label: "Vega", value: signedInr(g.vega, 0), sub: "per 1 point rise in IV" },
        ]}
      />
    </div>
  )
}

interface PnlRow {
  price: number
  move: number
  date: number
  expiry: number
}

const MOVES = [-5, -3, -2, -1, -0.5, 0, 0.5, 1, 2, 3, 5]

export function PnlTable({ legs, analysis, whatIf }: { legs: BuilderLeg[]; analysis: Analysis; whatIf: WhatIf }) {
  const { u, expiry } = useOptions()
  const rows = MOVES.map((move) => {
    const price = u.spot * (1 + move / 100)
    return { price, move, date: pnlAt(legs, price, whatIf.day, whatIf.iv, u, expiry), expiry: pnlAt(legs, price, analysis.horizon, 0, u, expiry) }
  })
  const dateName = whatIf.day === 0 ? "P&L today" : `P&L on ${dayLabel(whatIf.day)}`

  const columns = useMemo<ColumnDef<PnlRow>[]>(() => {
    const money = (v: number) => <span className={cn("ui-mono", toneClass(v))}>{signedInr(v, 0)}</span>
    return [
      { accessorKey: "price", header: "Index level", meta: { align: "left" }, cell: (c) => <span className="ui-mono">{int(c.row.original.price)}</span> },
      { accessorKey: "move", header: "Move", cell: (c) => <span className="ui-mono text-secondary-text">{pct(c.row.original.move, 1)}</span> },
      { accessorKey: "date", header: dateName, cell: (c) => money(c.row.original.date) },
      { accessorKey: "expiry", header: "P&L at expiry", cell: (c) => money(c.row.original.expiry) },
    ]
  }, [dateName])

  return <DataTable data={rows} columns={columns} label="Profit and loss at price points" rowClassName={(r) => (r.move === 0 ? "bg-[var(--bg-elevated)]" : undefined)} />
}
