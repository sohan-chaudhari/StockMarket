import { chartTheme } from "@/components/tv/EChart"
import { num } from "@/lib/format"
import type { Tick } from "./straddle"

export interface Line {
  name: string
  values: (number | null)[]
  average?: number[]
}

const palette = () => {
  const th = chartTheme()
  return [th.blue, th.amber, th.green, th.red, th.info, th.fg]
}

export function premiumOption(path: Tick[], lines: Line[], symbol: string) {
  const th = chartTheme()
  const colors = palette()
  // Keep the end tags apart: lines that finish close together get stacked tags, not overlapping ones.
  const all = lines.flatMap((l) => l.values.filter((v): v is number => v != null))
  const range = Math.max(1, Math.max(...all) - Math.min(...all))
  const lastOf = (l: Line) => l.values[l.values.length - 1] ?? 0
  const order = lines.map((l, i) => ({ i, v: lastOf(l) })).sort((a, b) => b.v - a.v)
  const nudge = new Array(lines.length).fill(0)
  order.forEach((o, k) => {
    if (k === 0) return
    const prev = order[k - 1]
    if (prev.v - o.v < range * 0.06) nudge[o.i] = nudge[prev.i] + 16
  })
  return {
    color: colors,
    grid: { left: 8, right: lines.some((l) => l.average) ? 92 : 64, top: 52, bottom: 8, containLabel: true },
    legend: {
      type: "scroll",
      top: 0,
      left: 0,
      itemGap: 12,
      itemWidth: 10,
      itemHeight: 10,
      textStyle: { color: th.text, fontFamily: th.mono, fontSize: 11 },
      data: [...lines.map((l) => l.name), symbol],
    },
    tooltip: { ...th.tooltip, trigger: "axis", valueFormatter: (v: number) => num(v) },
    xAxis: { type: "category", boundaryGap: false, data: path.map((t) => t.label), ...th.axis, splitLine: { show: false }, axisLabel: { ...th.axis.axisLabel, hideOverlap: true } },
    yAxis: [
      { type: "value", scale: true, name: "Combined ₹", nameTextStyle: { color: th.text, align: "left", fontSize: 10 }, position: "left", ...th.axis },
      // NIFTY scale only: labels hidden, value shown in the tooltip.
      { type: "value", scale: true, show: false, position: "right" },
    ],
    series: [
      ...lines.map((l, i) => {
        const color = colors[i % colors.length]
        const last = l.values[l.values.length - 1]
        return {
          name: l.name,
          type: "line",
          data: l.values,
          showSymbol: false,
          color,
          lineStyle: { width: 1.75 },
          endLabel: {
            show: true,
            distance: 6,
            offset: [0, nudge[i]],
            backgroundColor: color,
            color: th.elevated,
            padding: [1, 4],
            borderRadius: 3,
            fontFamily: th.mono,
            fontSize: 10,
            fontWeight: 600,
            formatter: (p: { value: number }) => num(p.value),
          },
          markPoint:
            last == null
              ? undefined
              : {
                  symbol: "circle",
                  symbolSize: 7,
                  itemStyle: { color },
                  label: { show: false },
                  data: [{ coord: [l.values.length - 1, last] }],
                },
        }
      }),
      ...lines.flatMap((l, i) =>
        l.average
          ? [
              {
                name: l.name,
                type: "line",
                data: l.average,
                showSymbol: false,
                color: colors[i % colors.length],
                lineStyle: { width: 1, type: "dashed" },
                tooltip: { valueFormatter: (v: number) => `avg ${num(v)}` },
                endLabel: {
                  show: true,
                  distance: 6,
                  backgroundColor: th.elevated,
                  borderColor: colors[i % colors.length],
                  borderWidth: 1,
                  color: colors[i % colors.length],
                  padding: [1, 4],
                  borderRadius: 3,
                  fontFamily: th.mono,
                  fontSize: 10,
                  formatter: (p: { value: number }) => `Avg ${num(p.value)}`,
                },
                labelLayout: { moveOverlap: "shiftY" },
              },
            ]
          : [],
      ),
      { name: symbol, type: "line", yAxisIndex: 1, data: path.map((t) => Math.round(t.spot * 100) / 100), showSymbol: false, color: th.muted, lineStyle: { width: 1, type: "dotted" } },
    ],
  }
}

export const lineColor = (i: number) => palette()[i % 6]
