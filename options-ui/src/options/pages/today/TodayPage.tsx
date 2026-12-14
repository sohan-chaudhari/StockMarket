import { useMemo, useState } from "react"
import { PillTabs } from "@/components/tv/controls"
import { useOptions } from "@/options/context"
import { keyLevels } from "@/options/shared/levels"
import { CallPanel } from "./CallPanel"
import { CandleChart } from "./CandleChart"
import { buildToday } from "./data"
import { MarketHeadline } from "./headline"
import { KeyLevels } from "./KeyLevels"
import { filterCalls, NO_FILTERS, type PastFilters } from "./history"
import { PastCallsFilters, PastCallsTable } from "./SignalHistory"

type BottomTab = "levels" | "past"

/**
 * "What should I do now?" One screen: the chart with a one-line read above it, a short strip
 * of levels or past calls under it, and the model's call on the right.
 */
export function TodayPage() {
  const { u, read, expiry, chain } = useOptions()
  const data = useMemo(() => buildToday(u), [u])
  const levels = useMemo(() => keyLevels(u, expiry, chain, read), [u, expiry, chain, read])
  const [picked, setPicked] = useState("")
  const [tab, setTab] = useState<BottomTab>("levels")
  const [filters, setFilters] = useState<PastFilters>(NO_FILTERS)
  // A different index or expiry goes back to the latest call.
  const view = `${u.symbol}|${expiry.id}`
  const [seen, setSeen] = useState(view)
  if (seen !== view) {
    setSeen(view)
    setPicked("")
  }
  const signal = data.signals.find((s) => s.id === picked) ?? data.signals[0]
  const calls = useMemo(() => filterCalls(data.signals, filters), [data.signals, filters])

  return (
    <div className="ov-page @container">
      <div className="grid min-h-0 min-w-0 flex-1 gap-x-5 overflow-y-auto @min-[860px]:overflow-visible @min-[860px]:grid-cols-[minmax(0,1fr)_340px] @min-[860px]:grid-rows-[minmax(0,1fr)]">
        <div className="flex min-h-0 min-w-0 flex-col">
          <MarketHeadline signal={signal} latest={signal.id === data.signals[0].id} levels={levels} />
          <CandleChart symbol={u.symbol} candles={data.candles} zones={data.zones} levels={levels} signal={signal} />
          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border py-1.5">
            <PillTabs
              size="sm"
              label="Bottom panel"
              value={tab}
              onChange={setTab}
              options={[
                { value: "levels", label: "Levels" },
                { value: "past", label: "Past calls" },
              ]}
            />
            {tab === "past" && <PastCallsFilters value={filters} onChange={setFilters} />}
          </div>
          <div className="h-[184px] shrink-0 min-w-0">
            {tab === "levels" ? (
              <KeyLevels spot={u.spot} levels={levels} expiryLabel={expiry.label} />
            ) : (
              <PastCallsTable signals={calls} selectedId={signal.id} onSelect={setPicked} />
            )}
          </div>
        </div>

        <div className="ov-pane min-w-0 border-t border-border pt-3 @min-[860px]:border-t-0 @min-[860px]:border-l @min-[860px]:pt-0 @min-[860px]:pl-5">
          <CallPanel signals={data.signals} signal={signal} onSelect={setPicked} />
        </div>
      </div>
    </div>
  )
}
