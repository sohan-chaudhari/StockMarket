import { useMemo } from "react"
import { engineFiiDerivatives, engineFlows, useEngineVersion } from "@/data/engine"
import { isLiveFeed } from "@/data/live"
import { chartTheme, EChart } from "@/components/tv/EChart"
import { int } from "@/lib/format"
import { Card, signedCr, sum, type Tone } from "../common"
import { FII_SEGMENTS, fiiDiiHistory } from "../data/market"

/** Cash-market net buying of FII and DII per session, with running totals. */
export function FiiCard({ days }: { days: number }) {
  const eng = useEngineVersion()
  // Real FII/DII sessions from the Options engine when it answers; the sample otherwise.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const history = useMemo(() => engineFlows() ?? fiiDiiHistory(), [eng])
  const sample = isLiveFeed() && !engineFlows()
  const shown = useMemo(() => history.slice(-days), [history, days])
  const option = useMemo(() => {
    const t = chartTheme()
    const fiiC = t.blue
    const diiC = t.amber
    const running = (values: number[]) => values.reduce<number[]>((acc, v) => [...acc, (acc.at(-1) ?? 0) + v], [])
    const bar = (name: string, data: number[], color: string) => ({ name, type: "bar", data, itemStyle: { color }, barMaxWidth: 14 })
    const line = (name: string, data: number[], color: string) => ({ name, type: "line", yAxisIndex: 1, data, symbol: "none", lineStyle: { color, width: 1.5, type: "dashed" }, itemStyle: { color } })
    return {
      grid: { ...t.grid, top: 12 },
      tooltip: { ...t.tooltip, trigger: "axis", valueFormatter: (v: number) => signedCr(v) },
      xAxis: { type: "category", data: shown.map((x) => x.date), ...t.axis, splitLine: { show: false } },
      yAxis: [
        { type: "value", ...t.axis, axisLabel: { ...t.axis.axisLabel, formatter: (v: number) => int(v) } },
        { type: "value", position: "right", ...t.axis, splitLine: { show: false }, axisLabel: { ...t.axis.axisLabel, formatter: (v: number) => int(v) } },
      ],
      series: [
        bar("FII", shown.map((x) => x.fii), fiiC),
        bar("DII", shown.map((x) => x.dii), diiC),
        line("FII running total", running(shown.map((x) => x.fii)), fiiC),
        line("DII running total", running(shown.map((x) => x.dii)), diiC),
      ],
    }
  }, [shown])

  const today = history[history.length - 1]
  const totalFii = sum(shown.map((x) => x.fii))
  const totalDii = sum(shown.map((x) => x.dii))
  const verb = (v: number) => (v >= 0 ? "buying" : "selling")
  const tone: Tone = today.fii >= 0 && today.dii >= 0 ? "up" : today.fii < 0 && today.dii < 0 ? "down" : "watch"
  const hint =
    tone === "watch"
      ? `FII ${verb(today.fii)}, DII ${verb(today.dii)}: opposite sides, mixed signal. Over ${shown.length} sessions FII net ${verb(totalFii)}.`
      : `FII and DII both ${verb(today.fii)} today, a stronger signal. Over ${shown.length} sessions FII net ${verb(totalFii)}, DII net ${verb(totalDii)}.`

  return (
    <Card
      className="min-h-0"
      title={sample ? "FII and DII: the big money (sample)" : "FII and DII: the big money"}
      hint={hint}
      actions={<span className="t-micro shrink-0 font-normal">Today: FII {signedCr(today.fii)} · DII {signedCr(today.dii)}</span>}
    >
      <EChart option={option} height="100%" className="h-full min-h-[180px] flex-1" label="Daily FII and DII net cash flow with running totals" />
    </Card>
  )
}

/** Where FII put money today: index and stock futures and options. */
export function FiiSegmentsCard() {
  const eng = useEngineVersion()
  // The latest session's real FII F&O split from the engine (NSE data); the sample otherwise.
  const real = engineFiiDerivatives()
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const rows = useMemo(() => real?.items ?? FII_SEGMENTS, [eng])
  const segments = useMemo(() => {
    const t = chartTheme()
    return {
      grid: { left: 8, right: 64, top: 4, bottom: 4, containLabel: true },
      tooltip: { ...t.tooltip, trigger: "item", valueFormatter: (v: number) => signedCr(v) },
      xAxis: { type: "value", ...t.axis, axisLine: { show: false }, axisLabel: { show: false }, splitLine: { show: false } },
      yAxis: { type: "category", inverse: true, data: rows.map((s) => s.label), ...t.axis, splitLine: { show: false } },
      series: [
        {
          type: "bar",
          barWidth: 12,
          data: rows.map((s) => ({
            value: s.value,
            itemStyle: { color: s.value >= 0 ? t.green : t.red },
            label: { show: true, position: s.value >= 0 ? "right" : "left", formatter: signedCr(s.value), color: t.fg, fontFamily: t.mono, fontSize: 11 },
          })),
          markLine: { silent: true, symbol: "none", label: { show: false }, lineStyle: { color: t.strong, type: "solid" }, data: [{ xAxis: 0 }] },
        },
      ],
    }
  }, [rows])
  return (
    <Card className="min-h-0" title={real ? `FII futures and options · ${real.date}` : isLiveFeed() ? "FII futures and options today (sample)" : "FII futures and options today"} hint="₹ crore, net. Green is buying, red is selling.">
      <EChart option={segments} height="100%" className="h-full min-h-[120px] flex-1" label="FII net in index and stock futures and options" />
    </Card>
  )
}
