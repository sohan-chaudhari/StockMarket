import { isLiveFeed } from "@/data/live"
import { engineIvHistory, engineIvRank, useEngineVersion } from "@/data/engine"
import { useMemo, useState, type ReactNode } from "react"
import { ArrowRight } from "lucide-react"
import { PillTabs } from "@/components/tv/controls"
import { EChart } from "@/components/tv/EChart"
import { Button } from "@/components/ui/button"
import { int, num, signed } from "@/lib/format"
import { useOptions } from "@/options/context"
import { Term } from "@/options/Term"
import { Answer, Card, Legend, StatBar, Toolbar, WhyList } from "../common"
import { ivData, skewData } from "../data/vol"
import { ivHistoryOption, skewOption } from "./charts"

type Range = "today" | "63" | "126" | "250"

export function VolatilityTab({ tabs }: { tabs: ReactNode }) {
  const { u, expiry, chain, read, go } = useOptions()
  const [range, setRange] = useState<Range>("250")
  const eng = useEngineVersion()
  const model = useMemo(() => ivData(u, chain, read.ivRank), [u, chain, read.ivRank])
  // With the engine connected, rank and percentile are the engine's (from its N-day IV
  // history); the modelled low/high are then hidden rather than shown as if real.
  const real = engineIvRank(u.symbol)
  // Real daily ATM IV from the engine (broken days removed): the chart, and the
  // low/high of the range, then come from it.
  const realHist = engineIvHistory(u.symbol)
  const iv = useMemo(() => {
    if (!real) return model
    const hist = realHist && realHist.length >= 5 ? realHist.map((d) => ({ label: d.date, iv: d.iv })) : null
    const vals = hist ? hist.map((h) => h.iv) : null
    return {
      ...model,
      percentile: real.percentile,
      ...(hist && vals ? { history: hist, low: Math.min(...vals), high: Math.max(...vals) } : {}),
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [model, eng])
  const histReal = !!real && !!realHist && realHist.length >= 5
  const span = real ? `${real.days}-day` : "52-week"
  const skew = useMemo(() => skewData(u, chain), [u, chain])

  const history = useMemo(() => ivHistoryOption(range === "today" ? iv.today : iv.history.slice(-Number(range)), iv, range !== "today"), [iv, range])
  const smile = useMemo(() => skewOption(skew, u.spot), [skew, u.spot])

  const level = iv.rank < 35 ? "cheap" : iv.rank > 65 ? "expensive" : "fairly priced"
  const meaning =
    level === "cheap"
      ? `Premiums are low compared with ${real ? `the last ${real.days} days` : "the past year"}: buyers pay less than usual and sellers collect less.`
      : level === "expensive"
        ? `Premiums are high compared with ${real ? `the last ${real.days} days` : "the past year"}: sellers collect more and buyers need a bigger move.`
        : "Premiums are near their usual level."
  const place = iv.rank < 35 ? "in the lower third" : iv.rank > 65 ? "in the upper third" : "in the middle"

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <Toolbar>
        {tabs}
        <span className="flex-1" />
        <PillTabs<Range>
          size="sm"
          label="History range"
          value={range}
          onChange={setRange}
          options={[
            { value: "today", label: "Today" },
            { value: "63", label: "3M" },
            { value: "126", label: "6M" },
            { value: "250", label: "1Y" },
          ]}
        />
      </Toolbar>

      <Answer
        tone="watch"
        label={`Options are ${level}`}
        text={
          <>
            {u.symbol} implied volatility is <span className="ui-mono">{num(iv.current, 1)}%</span>, {place} of its {span} range.
          </>
        }
        why={
          <WhyList
            items={[
              { title: "What it means", text: `${meaning} This is context, not a suggestion to trade.` },
              { title: "How unusual", text: `Today's IV is higher than ${num(iv.percentile, 0)}% of the last ${real ? real.days : iv.history.length} trading days.` },
              {
                title: "Right now",
                text: `IV is ${iv.regime === "Stable" ? "steady" : iv.regime.toLowerCase()} today: ${signed(iv.changePct, 1)}% against the average of the previous 5 readings (${num(iv.reference, 2)}%).`,
              },
            ]}
          />
        }
      />

      <StatBar
        items={[
          { label: <Term k="IV">ATM IV</Term>, value: `${num(iv.current, 1)}%`, sub: `${iv.regime} today` },
          { label: <Term k="IV rank" />, value: `${num(iv.rank, 0)}%`, sub: "Position between low and high" },
          { label: "IV percentile", value: `${num(iv.percentile, 0)}%`, sub: "Days with lower IV" },
          { label: <Term k="Expected move" />, value: `±${int(read.expectedMove)}`, sub: `pts by ${expiry.label}` },
        ]}
      />

      <div className="flex min-h-0 flex-1 flex-col pt-2">
        <div className="flex min-h-0 flex-1 flex-col gap-4 @4xl:flex-row">
          <Card
            className="min-h-0 flex-1"
            title={isLiveFeed() && (!histReal || range === "today") ? "IV history (sample)" : "IV history"}
            hint={range === "today" ? "How option prices moved through today's session." : `Shaded: bottom and top 35% of the ${span} range, labelled Cheap and Expensive.`}
            actions={<Legend className="mt-0" items={[{ color: "muted", label: "Dashed: today's close" }]} />}
          >
            <EChart option={history} height="100%" className="h-full min-h-[240px] flex-1" label="At-the-money implied volatility over time" />
          </Card>

          <aside className="flex min-h-0 shrink-0 flex-col gap-4 @4xl:w-[300px]">
            <Card title="Where IV sits" hint={`Position in the ${span} range.`}>
              <div className="relative h-2 rounded-full bg-elevated" role="meter" aria-label={`Where IV sits in its ${span} range`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={iv.rank}>
                <span aria-hidden className="absolute inset-y-0 left-0 w-[35%] rounded-l-full bg-up-soft" />
                <span aria-hidden className="absolute inset-y-0 right-0 w-[35%] rounded-r-full bg-down-soft" />
                <span aria-hidden className="absolute top-1/2 size-3.5 -translate-x-1/2 -translate-y-1/2 rounded-full bg-foreground" style={{ left: `${iv.rank}%` }} />
              </div>
              <div className="t-micro mt-2 flex justify-between font-normal">
                <span>
                  Cheap{(!real || histReal) && <> · <span className="ui-mono">{num(iv.low, 1)}%</span></>}
                </span>
                <span>
                  {(!real || histReal) && <><span className="ui-mono">{num(iv.high, 1)}%</span> · </>}Expensive
                </span>
              </div>
              <Button type="button" variant="outline" size="sm" className="t-label mt-3 !bg-transparent hover:!bg-[var(--bg-elevated)]" onClick={() => go("strategies")}>
                See strategies <ArrowRight />
              </Button>
            </Card>

            <Card
              className="min-h-0 flex-1"
              title="Call and put skew"
              hint={`Put skew ${signed(skew.skewPct, 1)}% (${skew.type.toLowerCase()}). Puts below the index, calls above.`}
            >
              <EChart option={smile} height="100%" className="h-full min-h-[180px] flex-1" label="Implied volatility by strike for out-of-the-money puts and calls" />
              <Legend className="mt-2" items={[{ color: "put", label: "Puts" }, { color: "call", label: "Calls" }]} />
            </Card>
          </aside>
        </div>
      </div>
    </div>
  )
}
