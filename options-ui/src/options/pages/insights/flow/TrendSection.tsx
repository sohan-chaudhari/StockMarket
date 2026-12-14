import { useMemo } from "react"
import { isLiveFeed } from "@/data/live"
import { chartTheme, EChart } from "@/components/tv/EChart"
import { int, num, oiShort } from "@/lib/format"
import { alpha, token } from "@/lib/theme"
import { Term } from "@/options/Term"
import { BUILD, Card, classify, istTime, Legend, signedOi, type Build } from "../common"
import type { Session } from "../data/session"

/** Index-level reading of "total OI change × index change". */
const indexUp = (b: Build) => b === "LB" || b === "SC"

/** Put/call ratio, call vs put OI and the 15-minute build-up strip. Two charts on top, one strip below. */
export function TrendView({ session, start, day = "", live = false }: { session: Session; start: number; day?: string; live?: boolean }) {
  const { times, spot, pcrOi, pcrVol, callOi, putOi } = session

  const pcr = useMemo(() => {
    const t = chartTheme()
    const line = (name: string, data: number[], color: string, extra: object = {}) => ({ name, type: "line", data: data.slice(start), symbol: "none", lineStyle: { color, width: 1.5 }, itemStyle: { color }, ...extra })
    return {
      grid: { ...t.grid, top: 12 },
      tooltip: { ...t.tooltip, trigger: "axis", valueFormatter: (v: number) => num(v, v > 100 ? 0 : 2) },
      xAxis: { type: "category", boundaryGap: false, data: times.slice(start).map(istTime), ...t.axis, splitLine: { show: false } },
      yAxis: [
        { type: "value", scale: true, ...t.axis, axisLabel: { ...t.axis.axisLabel, formatter: (v: number) => v.toFixed(2) } },
        { type: "value", scale: true, position: "right", ...t.axis, splitLine: { show: false }, axisLabel: { ...t.axis.axisLabel, formatter: (v: number) => int(v) } },
      ],
      series: [
        line("Put/Call (OI)", pcrOi, t.amber, { lineStyle: { color: t.amber, width: 2 } }),
        line("Put/Call (volume)", pcrVol, t.info, { lineStyle: { color: t.info, width: 1.5, type: "dashed" } }),
        line("Index", spot, alpha(t.fg, 0.55), { yAxisIndex: 1 }),
      ],
    }
  }, [times, spot, pcrOi, pcrVol, start])

  const oi = useMemo(() => {
    const t = chartTheme()
    const callC = token("--oi-call")
    const putC = token("--oi-put")
    const line = (name: string, data: number[], color: string) => ({
      name,
      type: "line",
      data: data.slice(start),
      symbol: "none",
      lineStyle: { color, width: 2 },
      itemStyle: { color },
      areaStyle: { color: alpha(color, 0.08) },
    })
    return {
      grid: { ...t.grid, top: 12 },
      tooltip: { ...t.tooltip, trigger: "axis", valueFormatter: (v: number) => oiShort(v) },
      xAxis: { type: "category", boundaryGap: false, data: times.slice(start).map(istTime), ...t.axis, splitLine: { show: false } },
      yAxis: { type: "value", scale: true, ...t.axis, axisLabel: { ...t.axis.axisLabel, formatter: (v: number) => oiShort(v) } },
      series: [line("Call OI", callOi, callC), line("Put OI", putOi, putC)],
    }
  }, [times, callOi, putOi, start])

  // 15-minute steps: was new money coming in or leaving, and which way did the index go?
  const buckets = useMemo(
    () =>
      times
        .map((_, i) => i)
        .filter((i) => i % 3 === 2 && i >= 5 && i >= start)
        .map((i) => {
          const change = callOi[i] + putOi[i] - callOi[i - 3] - putOi[i - 3]
          return { i, change, build: classify(change, spot[i] - spot[i - 3]) }
        }),
    [times, callOi, putOi, spot, start],
  )

  const strip = useMemo(() => {
    const t = chartTheme()
    return {
      grid: { ...t.grid, top: 8 },
      tooltip: {
        ...t.tooltip,
        trigger: "axis",
        formatter: (p: { dataIndex: number }[]) => {
          const b = buckets[p[0].dataIndex]
          return `${istTime(times[b.i])}<br/><b>${BUILD[b.build].label}</b><br/>Total OI ${signedOi(b.change)}<br/>Index ${int(spot[b.i])}`
        },
      },
      xAxis: { type: "category", data: buckets.map((b) => istTime(times[b.i])), ...t.axis, splitLine: { show: false } },
      yAxis: { type: "value", ...t.axis, splitNumber: 2, axisLabel: { ...t.axis.axisLabel, formatter: (v: number) => oiShort(Math.abs(v)).replace(/^/, v < 0 ? "-" : "") } },
      series: [
        {
          type: "bar",
          barMaxWidth: 28,
          data: buckets.map((b) => ({ value: b.change, itemStyle: { color: b.build === "NONE" ? t.muted : indexUp(b.build) ? t.green : t.red } })),
        },
      ],
    }
  }, [buckets, times, spot])

  const total = callOi[times.length - 1] + putOi[times.length - 1]
  const before = callOi[times.length - 4] + putOi[times.length - 4]
  const shift = ((total - before) / before) * 100
  const latest = buckets[buckets.length - 1]
  const note = `${Math.abs(shift) >= 5 ? "Sudden OI shift" : "No sudden OI jump"}: total OI ${shift >= 0 ? "+" : ""}${num(shift, 1)}% in 15 min${latest ? `, ${BUILD[latest.build].label.toLowerCase()}` : ""}.`

  // The intraday path is modelled (it ends at the live chain's totals) until the engine's
  // saved snapshots are wired in, so say so while the live feed is on.
  const tag = isLiveFeed() && !live ? " (sample)" : day ? ` · ${day}` : ""
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3">
      <div className="grid min-h-0 flex-1 gap-x-6 @4xl:grid-cols-2">
        <Card
          title={
            <>
              <Term k="PCR">Put/Call ratio</Term> through the day{tag}
            </>
          }
          hint="Rising = puts added faster than calls, often read as a floor building."
          actions={<Legend className="mt-0" items={[{ color: "amber", label: "By OI" }, { color: "muted", label: "By volume (dashed)" }, { color: "fg", label: "Index (right)" }]} />}
          className="min-h-0"
        >
          <EChart option={pcr} height="100%" className="h-full min-h-[220px]" label="Put/Call ratio by open interest and by volume, with the index" />
        </Card>
        <Card
          title={`Call OI vs put OI${tag}`}
          hint="Whichever line climbs faster shows where fresh positions go."
          actions={<Legend className="mt-0" items={[{ color: "call", label: "Calls" }, { color: "put", label: "Puts" }]} />}
          className="min-h-0"
        >
          <EChart option={oi} height="100%" className="h-full min-h-[220px]" label="Total call and put open interest through the day" />
        </Card>
      </div>
      <Card title={`Build-up through the day${tag}`} hint={note} className="h-[160px] shrink-0">
        <EChart option={strip} height="100%" className="h-full min-h-[110px]" label="Open interest added or removed every 15 minutes" />
      </Card>
    </div>
  )
}
