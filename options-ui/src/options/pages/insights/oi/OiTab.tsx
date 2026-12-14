import { useMemo, type ReactNode } from "react"
import { FilterSelect, PillTabs } from "@/components/tv/controls"
import { noOiChange, oiSince } from "@/data/live"
import { EChart } from "@/components/tv/EChart"
import { int, num, oiShort } from "@/lib/format"
import { useOptions } from "@/options/context"
import { Term } from "@/options/Term"
import { Answer, buildDirection, Card, classify, Legend, signedOi, StatBar, Toolbar } from "../common"
import { buildSession } from "../data/session"
import { timeOption } from "./heatmapChart"
import { WallsTable } from "./WallsTable"
import { wallsOption, type Measure } from "./wallsChart"
import { useKept } from "@/options/shared/useKept"

type View = "strike" | "time" | "table"
const VIEWS: { value: View; label: string }[] = [
  { value: "strike", label: "By strike" },
  { value: "time", label: "Through the day" },
  { value: "table", label: "Table" },
]

export function OiTab({ tabs }: { tabs: ReactNode }) {
  const { u, expiry, chain, read } = useOptions()
  const [view, setView] = useKept<View>("oi.view", "strike")
  const [measure, setMeasure] = useKept<Measure>("oi.measure", "total")
  const [width, setWidth] = useKept<"4" | "6" | "8">("oi.width", "6")
  const session = useMemo(() => buildSession(u, expiry, chain), [u, expiry, chain])

  const atm = Math.round(u.spot / u.step) * u.step
  const near = useMemo(() => chain.filter((r) => Math.abs(r.strike - atm) <= Number(width) * u.step), [chain, atm, width, u.step])
  const ceiling = read.resistance
  const floor = read.support

  const walls = useMemo(() => wallsOption({ rows: near, spot: u.spot, symbol: u.symbol, measure, ceiling, floor }), [near, u.spot, u.symbol, measure, ceiling, floor])

  // 7 strikes around the index; columns every hour since the open, plus the close
  const timeCols = useMemo(() => session.times.map((_, i) => i).filter((i) => (i > 0 && i % 12 === 0) || i === session.times.length - 1), [session.times])
  const heat = useMemo(() => {
    const strikes = session.strikes.filter((k) => Math.abs(k.strike - atm) <= 3 * u.step)
    return timeOption({ strikes, times: session.times, spot: session.spot, cols: timeCols })
  }, [session, atm, u.step, timeCols])

  const callOi = chain.reduce((s, r) => s + r.ce.oi, 0)
  const putOi = chain.reduce((s, r) => s + r.pe.oi, 0)
  const callChg = chain.reduce((s, r) => s + r.ce.oiChg, 0)
  const putChg = chain.reduce((s, r) => s + r.pe.oiChg, 0)
  const scan = chain.flatMap((r) => [buildDirection(classify(r.ce.oiChg, r.ce.chg), "CE"), buildDirection(classify(r.pe.oiChg, r.pe.chg), "PE")])
  const bulls = scan.filter((d) => d === "up").length
  const bears = scan.filter((d) => d === "down").length

  const legs = chain.flatMap((r) => [
    { name: `${int(r.strike)} call`, chg: r.ce.oiChg },
    { name: `${int(r.strike)} put`, chg: r.pe.oiChg },
  ])
  const added = legs.reduce((a, b) => (b.chg > a.chg ? b : a))
  const removed = legs.reduce((a, b) => (b.chg < a.chg ? b : a))

  const pcr = putOi / callOi
  const position = (u.spot - floor) / Math.max(1, ceiling - floor)
  const where =
    u.spot > ceiling ? "has broken above the ceiling" : u.spot < floor ? "has slipped below the floor" : position > 0.6 ? "is nearer the ceiling" : position < 0.4 ? "is nearer the floor" : "sits mid-way between them"

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <Toolbar>
        {tabs}
        <PillTabs<View> size="sm" label="OI view" value={view} onChange={setView} options={VIEWS} />
        <span className="flex-1" />
        {view === "strike" && (
          <>
            <FilterSelect<Measure>
              label="Measure"
              prefix="Show"
              value={measure}
              onChange={setMeasure}
              options={[
                { value: "total", label: "Total OI" },
                { value: "change", label: "Change today" },
              ]}
            />
            <FilterSelect
              label="Strikes around the index"
              prefix="Strikes"
              value={width}
              onChange={setWidth}
              options={[
                { value: "4", label: "±4" },
                { value: "6", label: "±6" },
                { value: "8", label: "±8" },
              ]}
            />
          </>
        )}
      </Toolbar>

      <Answer
        tone={read.tone}
        label={read.bias}
        text={`Calls stacked at ${int(ceiling)} (ceiling), puts at ${int(floor)} (floor). ${u.symbol} at ${int(u.spot)} ${where}.`}
        why={
          <dl className="grid gap-3 text-[13px]">
            <div>
              <dt className="t-micro">Why</dt>
              <dd className="t-body mt-0.5 text-secondary-text">The most contracts are open at these two strikes, often read as levels option sellers defend.</dd>
            </div>
            <div>
              <dt className="t-micro">Watch</dt>
              <dd className="t-body mt-0.5 text-secondary-text">
                A move through {int(ceiling)} or {int(floor)} while OI there falls means those sellers are giving up.
              </dd>
            </div>
            <div>
              <dt className="t-micro">Today</dt>
              <dd className="t-body mt-0.5 text-secondary-text">
                Most OI added: {added.name} ({signedOi(added.chg)}). Most removed:{" "}
                {removed.chg < 0 ? `${removed.name} (${signedOi(removed.chg)})` : "none, every strike added"}.
              </dd>
            </div>
            <div>
              <dt className="t-micro">Strike scan</dt>
              <dd className="t-body mt-0.5 text-secondary-text">
                {bulls} bullish and {bears} bearish build-ups across the chain.
              </dd>
            </div>
          </dl>
        }
      />

      <StatBar
        items={[
          { label: <Term k="PCR">Put/Call ratio</Term>, value: num(pcr), sub: pcr > 1 ? "More puts open" : "More calls open", tone: pcr > 1.15 ? "up" : pcr < 0.85 ? "down" : undefined },
          { label: "Call OI", value: oiShort(callOi), sub: noOiChange() ? "change: n/a yet" : `${signedOi(callChg)} ${oiSince() ? `since ${oiSince()}` : "today"}` },
          { label: "Put OI", value: oiShort(putOi), sub: noOiChange() ? "change: n/a yet" : `${signedOi(putChg)} ${oiSince() ? `since ${oiSince()}` : "today"}` },
          { label: "Most OI added today", value: noOiChange() ? "n/a yet" : added.name, sub: noOiChange() ? "OI change starts at the next market open" : signedOi(added.chg) },
        ]}
      />

      <div className="ov-tabbody flex min-h-0 flex-1 flex-col pt-2">
        {view === "strike" && (
          <Card
            className="flex-1"
            title="Open interest by strike"
            hint={`Calls grow left, puts grow right. Blue row = resistance ${int(ceiling)} (most call OI), amber row = support ${int(floor)} (most put OI). Dashed line is ${u.symbol}.`}
            actions={<Legend className="mt-0" items={[{ color: "call", label: "Calls" }, { color: "put", label: "Puts" }, { color: "fg", label: "Index" }]} />}
          >
            <EChart option={walls} height="100%" className="h-full min-h-[260px]" label={`Open interest by strike. Ceiling ${ceiling}, floor ${floor}.`} />
          </Card>
        )}

        {view === "time" && (
          <Card
            className="flex-1"
            title="Put-heavy / Call-heavy"
            hint="Change in OI since the open, per strike and time. Printed value is the net."
            actions={<Legend className="mt-0" items={[{ color: "put", label: "Put-heavy" }, { color: "call", label: "Call-heavy" }]} />}
          >
            <EChart option={heat} height="100%" className="h-full min-h-[260px]" label="Change in open interest since the open, put-heavy or call-heavy, by strike and time" />
          </Card>
        )}

        {view === "table" && (
          <div className="ui-scroll min-h-0 flex-1 overflow-auto">
            <WallsTable chain={chain} spot={u.spot} />
          </div>
        )}
      </div>
    </div>
  )
}
