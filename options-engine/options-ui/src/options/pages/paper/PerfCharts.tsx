import { useMemo } from "react"
import { chartTheme, EChart } from "@/components/tv/EChart"
import { signedInr } from "@/lib/format"
import { alpha } from "@/lib/theme"
import { series, type Period } from "./derive"
import type { Trade } from "./data"

export type Metric = "value" | "pnl" | "drawdown"

export const METRIC_LABELS: Record<Metric, string> = {
  value: "Account value",
  pnl: "Profit and loss",
  drawdown: "Fall from peak",
}

const lakh = (v: number) => `₹${(v / 1e5).toFixed(2)}L`
const thousands = (v: number) => `${v < 0 ? "-" : ""}₹${Math.abs(v / 1000).toFixed(0)}k`

/** One chart at a time, chosen by the metric dropdown. Fills the box it sits in. */
export function PerfChart({ closed, period, metric }: { closed: Trade[]; period: Period; metric: Metric }) {
  const data = useMemo(() => series(closed, period), [closed, period])

  const option = useMemo(() => {
    const th = chartTheme()
    const grid = { ...th.grid, top: 12 }
    const xAxis = { type: "category" as const, data: data.map((d) => d.label), ...th.axis, splitLine: { show: false } }
    const tooltip = (format: (v: number) => string) => ({ ...th.tooltip, trigger: "axis" as const, valueFormatter: (v: unknown) => format(Number(v)) })
    const yAxis = (format: (v: number) => string) => ({
      type: "value" as const,
      position: "right" as const,
      ...th.axis,
      axisLine: { show: false },
      axisLabel: { ...th.axis.axisLabel, formatter: format },
    })
    const showSymbol = data.length < 3

    if (metric === "value") {
      return {
        grid,
        xAxis,
        tooltip: tooltip(lakh),
        yAxis: { ...yAxis(lakh), scale: true },
        series: [{ name: "Account value", type: "line", data: data.map((d) => d.equity), showSymbol, lineStyle: { width: 2 }, color: th.blue, areaStyle: { color: alpha(th.blue, 0.08) } }],
      }
    }
    if (metric === "drawdown") {
      return {
        grid,
        xAxis,
        tooltip: tooltip((v) => `${v.toFixed(2)}%`),
        yAxis: { ...yAxis((v) => `${v.toFixed(1)}%`), max: 0 },
        series: [{ name: "Below peak", type: "line", data: data.map((d) => Number(d.drawdown.toFixed(2))), showSymbol, lineStyle: { width: 2 }, color: th.red, areaStyle: { color: alpha(th.red, 0.14) } }],
      }
    }
    return {
      grid,
      xAxis,
      tooltip: tooltip((v) => signedInr(v, 0)),
      yAxis: yAxis(thousands),
      series: [
        {
          name: "Booked P&L",
          type: "bar",
          barMaxWidth: 24,
          data: data.map((d) => ({
            value: Math.round(d.pnl),
            itemStyle: { color: d.pnl >= 0 ? th.green : th.red, borderRadius: d.pnl >= 0 ? [4, 4, 0, 0] : [0, 0, 4, 4] },
          })),
        },
      ],
    }
  }, [data, metric])

  if (!data.length) return <p className="t-body flex flex-1 items-center justify-center text-secondary-text">No closed trades to chart.</p>
  return <EChart label={`${METRIC_LABELS[metric]} by ${period}`} option={option} height="100%" className="h-full min-h-[260px]" />
}
