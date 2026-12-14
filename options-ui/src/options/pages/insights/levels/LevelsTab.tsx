import { useMemo, type ReactNode } from "react"
import { EChart } from "@/components/tv/EChart"
import { Signal } from "@/components/tv/layout"
import { Switch } from "@/components/ui/switch"
import { int, num, signed } from "@/lib/format"
import { useOptions } from "@/options/context"
import { gammaFlip } from "@/options/shared/levels"
import { Term } from "@/options/Term"
import { Answer, Card, DetailPopover, Legend, rupeeCr, StatBar, Toolbar, WhyList } from "../common"
import { dealerView, exposures, totals } from "../data/dealer"
import { ProGreeks } from "./ProGreeks"
import { strikeChart, type Mark } from "./strikeChart"
import { StrikeTableButton } from "./StrikeTable"
import { useKept } from "@/options/shared/useKept"

const REGIME = {
  calm: { name: "Calming", text: "calm moves down", why: "Often read as: dealers sell into rallies and buy into dips to stay hedged, so price drifts back." },
  amplify: { name: "Amplifying", text: "make moves bigger", why: "Often read as: dealers buy as price rises and sell as it falls, so breakouts can run further." },
  balanced: { name: "Balanced", text: "neither calm nor stretch moves", why: "Call and put hedging roughly cancel out." },
}

export function LevelsTab({ tabs }: { tabs: ReactNode }) {
  const { u, expiry, chain, read } = useOptions()
  const [pro, setPro] = useKept("levels.pro", false)
  const data = useMemo(() => exposures(u, expiry, chain), [u, expiry, chain])
  const flip = useMemo(() => gammaFlip(u, expiry, chain), [u, expiry, chain])
  const view = useMemo(() => dealerView(u, expiry, chain, read, data.gamma), [u, expiry, chain, read, data])
  const gamma = totals(data.gamma)
  const regime = REGIME[view.regime]
  const lean = view.signal === "up" ? "bullish" : view.signal === "down" ? "bearish" : "neutral"
  const zone = flip === null ? "No flip nearby" : u.spot > flip ? "Above the flip" : "Below the flip"

  const option = useMemo(() => {
    const marks: Mark[] = [
      { at: u.spot, label: "Index", tone: "fg" },
      { at: read.resistance, label: "Ceiling", tone: "call" },
      { at: read.support, label: "Floor", tone: "put" },
      ...(flip === null ? [] : [{ at: flip, label: "Flip", tone: "amber" as const }]),
    ]
    return strikeChart(data.gamma, u.step, marks, false)
  }, [data, u.spot, u.step, read.resistance, read.support, flip])

  const b = view.breakdown
  const impact = (v: number) => `${v >= 0 ? "+" : ""}${num(v * 100, 0)}%`

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <Toolbar>
        {tabs}
        <span className="flex-1" />
        <label htmlFor="pro-greeks" className="t-label flex cursor-pointer items-center gap-2">
          <Switch id="pro-greeks" checked={pro} onCheckedChange={setPro} />
          Pro greeks
        </label>
      </Toolbar>

      <Answer
        tone={view.signal}
        label={`Big money ${lean}`}
        text={
          <>
            <Term k="Dealer hedging">Dealer hedging</Term> is likely to {regime.text}. Score <span className="ui-mono">{signed(view.score, 1)}</span> of 10.
          </>
        }
        why={
          <WhyList
            items={[
              { title: "Why", text: regime.why },
              { title: "Watch", text: `Ceiling ${int(read.resistance)} and floor ${int(read.support)}: often read as where hedging pressure is strongest.` },
              { title: "This changes if", text: flip === null ? "No gamma flip level is close to the index right now." : `${u.symbol} crosses ${int(flip)}, the gamma flip, where hedging switches behaviour.` },
            ]}
          />
        }
      />

      <StatBar
        items={[
          { label: "Big money score", value: signed(view.score, 1), tone: view.signal, sub: "−10 bearish to +10 bullish" },
          { label: "Dealer gamma", value: rupeeCr(gamma.net, 0), sub: `${regime.name} · per 1% move` },
          { label: <Term k="Gamma flip">Gamma flip</Term>, value: flip === null ? "—" : int(flip), sub: zone },
          { label: "Pin strike", value: view.pin === null ? "—" : int(view.pin), sub: view.pin === null ? `${expiry.days} days left, no pin yet` : "Price magnet" },
        ]}
      />

      <div className="flex min-h-0 flex-1 flex-col pt-2">
        {pro ? (
          <ProGreeks data={data} step={u.step} spot={u.spot} days={expiry.days} />
        ) : (
          <div className="flex min-h-0 flex-1 flex-col gap-4 @4xl:flex-row">
            <Card className="min-h-0 flex-1" title="Dealer gamma by strike" hint="Tall bars are where dealers hedge most; price often reacts there.">
              <EChart option={option} height="100%" className="h-full min-h-[240px] flex-1" label="Dealer gamma exposure by strike with index, floor, ceiling and flip level" />
            </Card>
            <aside className="flex shrink-0 flex-col gap-3 @4xl:w-[280px]">
              <Card title="Calls and puts" hint="Net dealer gamma, all strikes.">
                <dl className="ui-mono grid gap-2 text-[13px]">
                  <div className="flex justify-between gap-3">
                    <dt className="t-label">Calls</dt>
                    <dd>{rupeeCr(gamma.call, 0)}</dd>
                  </div>
                  <div className="flex justify-between gap-3">
                    <dt className="t-label">Puts</dt>
                    <dd>{rupeeCr(gamma.put, 0)}</dd>
                  </div>
                  <div className="flex justify-between gap-3">
                    <dt className="t-label">
                      <Term k="Max pain">Max pain</Term> <span className="t-micro font-normal">(minor)</span>
                    </dt>
                    <dd>{int(read.maxPain)}</dd>
                  </div>
                </dl>
                <Legend className="mt-3" items={[{ color: "call", label: "Call gamma" }, { color: "put", label: "Put gamma" }]} />
              </Card>
              <Card title="Detail" hint="The numbers behind the score and the chart.">
                <div className="flex flex-wrap gap-2">
                  <DetailPopover label="Score breakdown">
                    <ul>
                      {view.votes.map((v) => (
                        <li key={v.name} className="flex items-center gap-3 border-b border-border py-2">
                          <div className="min-w-0 flex-1">
                            <p className="t-label">{v.name}</p>
                            <p className="t-micro mt-0.5 font-normal">{v.reason}</p>
                          </div>
                          <span className="ui-mono w-10 shrink-0 text-right text-[13px]">{v.tone === "watch" ? "0.0" : signed(v.tone === "up" ? v.strength : -v.strength, 1)}</span>
                          <span className="w-[72px] shrink-0">
                            <Signal tone={v.tone}>{v.tone === "up" ? "Bullish" : v.tone === "down" ? "Bearish" : "Neutral"}</Signal>
                          </span>
                        </li>
                      ))}
                    </ul>
                    <dl className="ui-mono mt-2 grid grid-cols-2 gap-x-4 gap-y-1 text-[12px]">
                      <dt className="t-micro">Confidence</dt>
                      <dd>{num(view.confidence, 0)}%</dd>
                      <dt className="t-micro">Agreement</dt>
                      <dd>{num(b.agreement * 100, 0)}%</dd>
                      <dt className="t-micro">Evidence</dt>
                      <dd>{num(b.evidence * 100, 0)}% with a view</dd>
                      <dt className="t-micro">Starting confidence</dt>
                      <dd>{num(b.base, 0)}%</dd>
                      <dt className="t-micro">Volume effect</dt>
                      <dd>{impact(b.volume)}</dd>
                      <dt className="t-micro">Crowding effect</dt>
                      <dd>{impact(b.concentration)}</dd>
                      <dt className="t-micro">OI change effect</dt>
                      <dd>{impact(b.netOi)}</dd>
                    </dl>
                  </DetailPopover>
                  <StrikeTableButton rows={data.gamma} label="Dealer gamma by strike" />
                </div>
              </Card>
            </aside>
          </div>
        )}
      </div>
    </div>
  )
}
