import { useMemo, useState } from "react"
import { EChart } from "@/components/tv/EChart"
import { PillTabs } from "@/components/tv/controls"
import { Button } from "@/components/ui/button"
import { Slider } from "@/components/ui/slider"
import { Switch } from "@/components/ui/switch"
import { int } from "@/lib/format"
import { useOptions } from "@/options/context"
import { Answer, Greeks, KeyNumbers, PnlTable, WhyPanel, winSentence } from "./Analysis"
import { dayLabel, pnlAt, type Analysis, type BuilderLeg } from "./math"
import { payoffOption } from "./payoffOption"

export interface WhatIf {
  /** Days from today. */
  day: number
  /** Index move in percent. */
  move: number
  /** IV change in points. */
  iv: number
}

type View = "payoff" | "greeks" | "pnl"

function WhatIfSlider({ label, display, value, min, max, step, onChange }: { label: string; display: string; value: number; min: number; max: number; step: number; onChange: (v: number) => void }) {
  return (
    <div role="group" aria-label={label} className="min-w-0">
      <div className="mb-1 flex items-baseline justify-between gap-2 whitespace-nowrap">
        <span className="truncate text-[11px] text-secondary-text">{label}</span>
        <span className="ui-mono text-[11.5px]">{display}</span>
      </div>
      <Slider value={[value]} min={min} max={max} step={step} disabled={max <= min} onValueChange={([v]) => onChange(v)} />
    </div>
  )
}

/** Right-hand pane: payoff, greeks and price-point table as tabs, with the what-if sliders under the chart. */
export function PayoffPanel({
  legs,
  analysis,
  whatIf,
  setWhatIf,
}: {
  /** Only the switched-on legs. */
  legs: BuilderLeg[]
  analysis: Analysis
  whatIf: WhatIf
  setWhatIf: (w: WhatIf) => void
}) {
  const { u, expiry, chain } = useOptions()
  const [view, setView] = useState<View>("payoff")
  const [showOi, setShowOi] = useState(false)
  const { day, move, iv } = whatIf
  const target = u.spot * (1 + move / 100)

  const option = useMemo(() => {
    const strikes = legs.map((l) => l.strike)
    const levels = [u.spot, target, ...strikes]
    const min = Math.min(...levels)
    const max = Math.max(...levels)
    const span = Math.max(max - min, u.spot * 0.05)
    const lo = min - span * 0.5
    const hi = max + span * 0.5
    const xs = [...new Set([...Array.from({ length: 161 }, (_, i) => lo + ((hi - lo) * i) / 160), ...strikes, ...analysis.breakevens.filter((b) => b > lo && b < hi)])].sort((a, b) => a - b)
    return payoffOption({
      lo,
      hi,
      xs,
      atExpiry: (x) => pnlAt(legs, x, analysis.horizon, 0, u, expiry),
      onDate: (x) => pnlAt(legs, x, day, iv, u, expiry),
      dateName: day === 0 ? "Today" : `On ${dayLabel(day)}`,
      spot: u.spot,
      whatIf: target,
      breakevens: analysis.breakevens,
      oi: showOi ? chain.filter((r) => r.strike >= lo && r.strike <= hi).map((r) => ({ strike: r.strike, call: r.ce.oi, put: r.pe.oi })) : [],
      step: u.step,
    })
  }, [legs, analysis, u, expiry, chain, day, iv, target, showOi])

  const dirty = day !== 0 || move !== 0 || iv !== 0
  const onDate = pnlAt(legs, target, day, iv, u, expiry)
  const atExpiry = pnlAt(legs, target, analysis.horizon, 0, u, expiry)
  const when = analysis.horizon === expiry.days ? expiry.label : dayLabel(analysis.horizon)
  const dateName = day === 0 ? `At ${int(target)} today` : `At ${int(target)} on ${dayLabel(day)}`
  const answer = winSentence(analysis, u.symbol, when)

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-1.5">
      <div className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1">
        <PillTabs<View>
          size="sm"
          label="Profit and loss views"
          value={view}
          onChange={setView}
          options={[
            { value: "payoff", label: "Payoff" },
            { value: "greeks", label: "Greeks" },
            { value: "pnl", label: "P&L at points" },
          ]}
        />
        {view === "payoff" && (
          <label className="flex cursor-pointer items-center gap-1.5 text-[12px] text-secondary-text">
            <Switch size="sm" checked={showOi} onCheckedChange={setShowOi} />
            Open interest
          </label>
        )}
        <span className="flex-1" />
        {dirty && (
          <Button variant="ghost" size="xs" onClick={() => setWhatIf({ day: 0, move: 0, iv: 0 })}>
            Reset what-if
          </Button>
        )}
        <WhyPanel analysis={analysis} symbol={u.symbol} when={when} />
      </div>

      <Answer text={answer} />
      <KeyNumbers analysis={analysis} dateName={dateName} onDate={onDate} atExpiry={atExpiry} />

      <div className="ov-tabbody flex min-h-0 flex-1 flex-col">
        {view === "payoff" && (
          <EChart option={option} height="100%" className="h-full min-h-[200px]" label={`Payoff chart for the ${u.symbol} strategy: profit and loss against index level`} />
        )}
        {view === "greeks" && (
          <div className="ov-pane min-h-0 flex-1 py-2">
            <Greeks legs={legs} />
          </div>
        )}
        {view === "pnl" && (
          <div className="ov-pane min-h-0 flex-1">
            <PnlTable legs={legs} analysis={analysis} whatIf={whatIf} />
          </div>
        )}
      </div>

      <div className="grid shrink-0 grid-cols-3 gap-x-4 border-t border-border pt-2 pb-1">
        <WhatIfSlider
          label="Target date"
          display={day === 0 ? "Today" : dayLabel(day)}
          value={day}
          min={0}
          max={analysis.horizon}
          step={1}
          onChange={(v) => setWhatIf({ ...whatIf, day: v })}
        />
        <WhatIfSlider
          label={`${u.symbol} at`}
          display={`${int(target)} (${move > 0 ? "+" : ""}${move.toFixed(2)}%)`}
          value={move}
          min={-8}
          max={8}
          step={0.25}
          onChange={(v) => setWhatIf({ ...whatIf, move: v })}
        />
        <WhatIfSlider
          label="IV change"
          display={`${iv > 0 ? "+" : ""}${iv} pts`}
          value={iv}
          min={-10}
          max={10}
          step={0.5}
          onChange={(v) => setWhatIf({ ...whatIf, iv: v })}
        />
      </div>
    </div>
  )
}
