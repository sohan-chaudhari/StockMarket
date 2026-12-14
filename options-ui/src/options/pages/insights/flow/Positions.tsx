import { isLiveFeed } from "@/data/live"
import { useState } from "react"
import { PillTabs } from "@/components/tv/controls"
import { num, oiShort, toneClass } from "@/lib/format"
import { cn } from "@/lib/utils"
import { Card, signedOi } from "../common"
import { enginePositions, useEngineVersion } from "@/data/engine"
import { POSITIONS_BY_PARTY, type Instrument } from "../data/market"

/** Long vs short open positions by participant type. */
export function PositionsCard() {
  useEngineVersion()
  // NSE participant-wise index OPTIONS OI from the engine (calls and puts only:
  // its source has no futures split, so the Futures tab is hidden on real data).
  const real = enginePositions()
  const [picked, setInstrument] = useState<Instrument>("futures")
  const instrument: Instrument = real && picked === "futures" ? "calls" : picked
  const parties = real && instrument !== "futures" ? real[instrument] : POSITIONS_BY_PARTY[instrument]
  const verbs = instrument === "futures" ? ["Long", "Short"] : ["Bought", "Sold"]
  return (
    <Card
      className="min-h-0"
      title={real ? `Long vs short positions · ${real.date}` : isLiveFeed() ? "Long vs short positions (sample)" : "Long vs short positions"}
      hint={real ? "Who holds which side in index options (NSE participant data, contracts)." : "Who holds which side in index contracts."}
      actions={
        <PillTabs<Instrument>
          size="sm"
          label="Contract type"
          value={instrument}
          onChange={setInstrument}
          options={[
            ...(real ? [] : [{ value: "futures" as Instrument, label: "Futures" }]),
            { value: "calls", label: "Calls" },
            { value: "puts", label: "Puts" },
          ]}
        />
      }
    >
      <ul className="min-h-0 flex-1 overflow-auto">
        {parties.map((p) => {
          const share = (p.long / (p.long + p.short)) * 100
          return (
            <li key={p.name} className="border-b border-border py-2">
              <div className="flex flex-wrap items-baseline justify-between gap-x-3 text-[13px]">
                <span className="t-label">{p.name}</span>
                <span className="t-micro font-normal">
                  Net <span className="ui-mono text-foreground">{signedOi(p.long - p.short)}</span> · today <span className={cn("ui-mono", toneClass(p.netChg))}>{signedOi(p.netChg)}</span>
                </span>
              </div>
              <div aria-hidden className="mt-1.5 flex h-1.5 gap-0.5 overflow-hidden rounded-full">
                <span className="bg-up" style={{ width: `${share}%` }} />
                <span className="flex-1 bg-down" />
              </div>
              <div className="ui-mono mt-1 flex justify-between text-[11px]">
                <span className="ui-text-green">
                  {verbs[0]} {oiShort(p.long)} ({num(share, 0)}%)
                </span>
                <span className="ui-text-red">
                  {verbs[1]} {oiShort(p.short)} ({num(100 - share, 0)}%)
                </span>
              </div>
            </li>
          )
        })}
      </ul>
    </Card>
  )
}
