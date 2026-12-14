import { useMemo, useState } from "react"
import { PillTabs } from "@/components/tv/controls"
import { EChart } from "@/components/tv/EChart"
import { int } from "@/lib/format"
import { Term } from "@/options/Term"
import { Card, Legend, rupeeCr } from "../common"
import { totals, type Greek, type StrikeValue } from "../data/dealer"
import { strikeChart, type Mark } from "./strikeChart"
import { StrikeTableButton } from "./StrikeTable"

type Pro = Exclude<Greek, "gamma">

const ABOUT: Record<Pro, { name: string; hint: string; read: (up: boolean) => string }> = {
  delta: {
    name: "Delta",
    hint: "How much open positions gain or lose when the index moves.",
    read: (up) => `Net delta is ${up ? "positive: often read as dealer hedging softening rallies" : "negative: often read as dealer hedging adding to falls"}.`,
  },
  vanna: {
    name: "Vanna",
    hint: "How delta shifts when implied volatility changes (per 1 IV point).",
    read: (up) => `If IV rises, hedgers would need to ${up ? "buy" : "sell"} the index to stay balanced.`,
  },
  charm: {
    name: "Charm",
    hint: "How delta shifts just because a day passes. It grows as expiry nears.",
    read: (up) => `Time passing alone tilts hedging towards ${up ? "buying" : "selling"}.`,
  },
  theta: {
    name: "Theta",
    hint: "Rupees of option value that melt away each day.",
    read: () => "This is what option buyers as a group lose per day, and sellers earn, if nothing else moves.",
  },
  vega: {
    name: "Vega",
    hint: "Change in option value when implied volatility moves by 1 point.",
    read: () => "A 1-point rise in IV adds this much to open option value, hurting sellers.",
  },
}

/** Other greeks across the chain: same chart-plus-side-column layout as the gamma view. */
export function ProGreeks({ data, step, spot, days }: { data: Record<Greek, StrikeValue[]>; step: number; spot: number; days: number }) {
  const [greek, setGreek] = useState<Pro>("delta")
  const rows = data[greek]
  const about = ABOUT[greek]
  const t = totals(rows)
  const peak = (key: "call" | "put") => rows.reduce((a, b) => (Math.abs(b[key]) > Math.abs(a[key]) ? b : a)).strike
  const peakCall = peak("call")
  const peakPut = peak("put")

  const option = useMemo(() => {
    const marks: Mark[] = [
      { at: spot, label: "Index", tone: "fg" },
      { at: peakCall, label: "Peak call", tone: "call" },
      { at: peakPut, label: "Peak put", tone: "put" },
    ]
    return strikeChart(rows, step, marks, greek !== "theta" && greek !== "vega")
  }, [rows, step, spot, peakCall, peakPut, greek])

  const summary = (["delta", "gamma", "theta", "vega"] as const).map((g) => ({ g, net: totals(data[g]).net }))
  const showRunning = greek !== "theta" && greek !== "vega"

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-4 @4xl:flex-row">
      <Card
        className="min-h-0 flex-1"
        title={`Pro: ${about.name}`}
        hint={about.hint}
        actions={
          <PillTabs<Pro>
            size="sm"
            label="Greek"
            value={greek}
            onChange={setGreek}
            options={(Object.keys(ABOUT) as Pro[]).map((g) => ({ value: g, label: ABOUT[g].name }))}
          />
        }
      >
        <EChart option={option} height="100%" className="h-full min-h-[240px] flex-1" label={`${about.name} exposure by strike, calls and puts`} />
      </Card>
      <aside className="flex shrink-0 flex-col gap-3 @4xl:w-[280px]">
        <Card title="Totals" hint={about.read(t.net >= 0)} className="min-h-0">
          <dl className="ui-mono grid gap-2 text-[13px]">
            <div className="flex justify-between gap-3">
              <dt className="t-label">Call {greek}</dt>
              <dd>{rupeeCr(t.call, 0)}</dd>
            </div>
            <div className="flex justify-between gap-3">
              <dt className="t-label">Put {greek}</dt>
              <dd>{rupeeCr(t.put, 0)}</dd>
            </div>
            <div className="flex justify-between gap-3">
              <dt className="t-label">Peak call strike</dt>
              <dd>{int(peakCall)}</dd>
            </div>
            <div className="flex justify-between gap-3">
              <dt className="t-label">Peak put strike</dt>
              <dd>{int(peakPut)}</dd>
            </div>
            <div className="flex justify-between gap-3">
              <dt className="t-label">Days to expiry</dt>
              <dd>{days}</dd>
            </div>
          </dl>
          <Legend className="mt-3" items={[{ color: "call", label: "Calls" }, { color: "put", label: "Puts" }, ...(showRunning ? [{ color: "amber" as const, label: "Running net" }] : [])]} />
        </Card>
        <Card title="Net across the chain" hint={<>Rho is not provided by the data feed (<Term k="Rho">what is Rho?</Term>)</>}>
          <dl className="ui-mono grid gap-2 text-[13px]">
            {summary.map((x) => (
              <div key={x.g} className="flex justify-between gap-3">
                <dt className="t-label capitalize">{x.g}</dt>
                <dd className={x.net >= 0 ? "ui-text-green" : "ui-text-red"}>{rupeeCr(x.net, 0)}</dd>
              </div>
            ))}
          </dl>
          <div className="mt-3">
            <StrikeTableButton rows={rows} label={`${about.name} by strike`} />
          </div>
        </Card>
      </aside>
    </div>
  )
}
