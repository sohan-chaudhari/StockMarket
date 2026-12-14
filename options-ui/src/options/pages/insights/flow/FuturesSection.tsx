import { isLiveFeed } from "@/data/live"
import { useMemo } from "react"
import { chartTheme, EChart } from "@/components/tv/EChart"
import { Empty } from "@/components/ui/empty"
import { int, num, oiShort, pct } from "@/lib/format"
import { alpha } from "@/lib/theme"
import { BUILD, Card, classify } from "../common"
import type { FuturePoint } from "../data/market"

/** What the futures window says: OI change, price change and the build-up pattern. Null when there is no data. */
export function futuresRead(points: FuturePoint[]) {
  if (!points.length) return null
  const first = points[0]
  const last = points[points.length - 1]
  const oiPct = ((last.oi - first.oi) / first.oi) * 100
  const build = classify(last.oi - first.oi, last.price - first.price)
  const jumps = points.slice(1).map((p, i) => ({ from: points[i], to: p, change: ((p.oi - points[i].oi) / points[i].oi) * 100 }))
  const jump = jumps.reduce((a, b) => (Math.abs(b.change) > Math.abs(a.change) ? b : a))
  return { first, last, oiPct, build, bullish: build === "LB" || build === "SC", jump }
}

/** Futures open interest and price. Window comes from the page toolbar. */
export function FuturesCard({ points, span, symbolNote, live = false }: { points: FuturePoint[]; span: "1" | "3" | "10"; symbolNote: string; live?: boolean }) {
  const read = useMemo(() => futuresRead(points), [points])

  const option = useMemo(() => {
    if (!points.length) return {}
    const t = chartTheme()
    return {
      grid: { ...t.grid, top: 12 },
      tooltip: {
        ...t.tooltip,
        trigger: "axis",
        formatter: (p: { dataIndex: number }[]) => {
          const x = points[p[0].dataIndex]
          return `${x.day} ${x.time}<br/>Futures OI <b>${oiShort(x.oi)}</b><br/>Futures price <b>${num(x.price)}</b>`
        },
      },
      xAxis: { type: "category", data: points.map((p) => (span === "1" ? p.time : `${p.day} ${p.time}`)), ...t.axis, splitLine: { show: false } },
      yAxis: [
        { type: "value", scale: true, ...t.axis, axisLabel: { ...t.axis.axisLabel, formatter: (v: number) => oiShort(v) } },
        { type: "value", scale: true, position: "right", ...t.axis, splitLine: { show: false }, axisLabel: { ...t.axis.axisLabel, formatter: (v: number) => int(v) } },
      ],
      series: [
        { name: "Futures OI", type: "bar", barCategoryGap: "20%", data: points.map((p) => p.oi), itemStyle: { color: alpha(t.blue, 0.4) } },
        { name: "Futures price", type: "line", yAxisIndex: 1, data: points.map((p) => p.price), symbol: "none", lineStyle: { color: t.amber, width: 2 }, itemStyle: { color: t.amber } },
      ],
    }
  }, [points, span])

  if (!read)
    return (
      <Card className="min-h-0" title="Futures open interest" hint="Bigger players' leveraged positions.">
        <Empty className="t-body py-6 text-secondary-text">Futures OI is tracked for NIFTY and BANKNIFTY only. Switch the index at the top to see it.</Empty>
      </Card>
    )

  const hint = `${BUILD[read.build].label}, ${read.bullish ? "often read as bullish" : "often read as bearish"}. ${symbolNote}`
  return (
    <Card className="min-h-0" title={isLiveFeed() && !live ? "Futures open interest (sample)" : "Futures open interest"} hint={hint} actions={<span className="t-micro shrink-0 font-normal">OI {pct(read.oiPct, 1)}</span>}>
      <EChart option={option} height="100%" className="h-full min-h-[180px] flex-1" label="Futures open interest and futures price" />
    </Card>
  )
}
