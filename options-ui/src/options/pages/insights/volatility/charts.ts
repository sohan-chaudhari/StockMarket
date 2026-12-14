import type { EChartsCoreOption } from "echarts/core"
import { chartTheme } from "@/components/tv/EChart"
import { int, num } from "@/lib/format"
import { alpha, token } from "@/lib/theme"
import type { IvData, IvPoint, Skew } from "../data/vol"

const pctAxis = (v: number) => `${v.toFixed(1)}%`

/** IV over time. With `bands`, the cheap and expensive thirds of the 52-week range are shaded. */
export function ivHistoryOption(points: IvPoint[], iv: IvData, bands: boolean): EChartsCoreOption {
  const t = chartTheme()
  const range = iv.high - iv.low
  const cheap = iv.low + 0.35 * range
  const dear = iv.low + 0.65 * range
  const zone = (name: string, from: number, to: number, color: string) => [
    { name, yAxis: from, itemStyle: { color: alpha(color, 0.08) }, label: { position: "insideLeft", color, fontFamily: t.mono, fontSize: 11 } },
    { yAxis: to },
  ]
  return {
    grid: { ...t.grid, top: 12, right: 52 },
    tooltip: { ...t.tooltip, trigger: "axis", valueFormatter: (v: number) => `${num(v)}%` },
    xAxis: { type: "category", boundaryGap: false, data: points.map((p) => p.label), ...t.axis, splitLine: { show: false } },
    yAxis: bands
      ? { type: "value", min: Math.floor(iv.low - 0.5), max: Math.ceil(iv.high + 0.5), ...t.axis, axisLabel: { ...t.axis.axisLabel, formatter: pctAxis } }
      : { type: "value", scale: true, ...t.axis, axisLabel: { ...t.axis.axisLabel, formatter: pctAxis } },
    series: [
      {
        name: "ATM IV",
        type: "line",
        data: points.map((p) => Number(p.iv.toFixed(3))),
        symbol: "none",
        lineStyle: { color: t.info, width: 1.75 },
        itemStyle: { color: t.info },
        areaStyle: bands ? undefined : { color: alpha(t.info, 0.08) },
        markArea: bands ? { silent: true, data: [zone("Cheap", iv.low, cheap, t.green), zone("Expensive", dear, iv.high, t.red)] } : undefined,
        markLine: {
          silent: true,
          symbol: "none",
          lineStyle: { color: t.fg, type: "dashed", opacity: 0.6 },
          label: { formatter: `${num(iv.current, 1)}%`, color: t.fg, fontFamily: t.mono, fontSize: 11 },
          data: [{ yAxis: iv.current }],
        },
      },
    ],
  }
}

export function skewOption(skew: Skew, spot: number): EChartsCoreOption {
  const t = chartTheme()
  // puts and calls use the OI palette (red and green are reserved for direction)
  const putC = token("--oi-put")
  const callC = token("--oi-call")
  const atm = skew.strikes.reduce((best, k, i) => (Math.abs(k - spot) < Math.abs(skew.strikes[best] - spot) ? i : best), 0)
  const line = (name: string, data: (number | null)[], color: string) => ({
    name,
    type: "line",
    data: data.map((v) => (v === null ? null : Number(v.toFixed(2)))),
    symbolSize: 5,
    lineStyle: { color, width: 2 },
    itemStyle: { color },
  })
  return {
    grid: { ...t.grid, top: 24 },
    tooltip: { ...t.tooltip, trigger: "axis", valueFormatter: (v: number | null) => (v == null ? "—" : `${num(v)}%`) },
    xAxis: { type: "category", data: skew.strikes.map((k) => int(k)), ...t.axis, splitLine: { show: false }, axisLabel: { ...t.axis.axisLabel, hideOverlap: true } },
    yAxis: { type: "value", scale: true, ...t.axis, axisLabel: { ...t.axis.axisLabel, formatter: pctAxis } },
    series: [
      {
        ...line("Put IV", skew.puts, putC),
        markLine: {
          silent: true,
          symbol: "none",
          lineStyle: { color: t.fg, type: "dashed", opacity: 0.5 },
          label: { formatter: "At the money", color: t.text, fontFamily: t.mono, fontSize: 11 },
          data: [{ xAxis: atm }],
        },
      },
      line("Call IV", skew.calls, callC),
    ],
  }
}
