import type { EChartsCoreOption } from "echarts/core"
import { chartTheme } from "@/components/tv/EChart"
import { int } from "@/lib/format"
import { alpha, token } from "@/lib/theme"
import { rupeeCr } from "../common"
import type { StrikeValue } from "../data/dealer"

export interface Mark {
  at: number
  label: string
  tone: "fg" | "call" | "put" | "amber"
}

/** Call and put exposure per strike on a number axis, so the index level sits exactly where it is. */
export function strikeChart(rows: StrikeValue[], step: number, marks: Mark[], cumulative: boolean): EChartsCoreOption {
  const t = chartTheme()
  // calls and puts use the OI palette; red and green stay reserved for direction
  const callC = token("--oi-call")
  const putC = token("--oi-put")
  const colors = { fg: t.fg, call: callC, put: putC, amber: t.amber }
  const running = rows.reduce<number[]>((acc, r) => [...acc, (acc.at(-1) ?? 0) + r.call + r.put], [])
  const byStrike = new Map(rows.map((r) => [r.strike, r]))
  const crore = (v: number) => {
    const c = v / 1e7
    return Math.abs(c) >= 1000 ? `${(c / 1000).toFixed(0)}K` : c.toFixed(Math.abs(c) < 10 && c !== 0 ? 1 : 0)
  }
  const bar = (name: string, key: "call" | "put", color: string) => ({
    name,
    type: "bar",
    stack: "x",
    barWidth: "2.6%",
    data: rows.map((r) => [r.strike, r[key]]),
    itemStyle: { color: alpha(color, 0.8) },
  })
  return {
    grid: { ...t.grid, top: 40 },
    tooltip: {
      ...t.tooltip,
      trigger: "axis",
      formatter: (p: { value: number[] }[]) => {
        const r = byStrike.get(p[0].value[0])
        if (!r) return ""
        return `<b>Strike ${int(r.strike)}</b><br/>Calls ${rupeeCr(r.call)}<br/>Puts ${rupeeCr(r.put)}<br/>Net ${rupeeCr(r.call + r.put)}`
      },
    },
    xAxis: {
      type: "value",
      min: rows[0].strike - step / 2,
      max: rows[rows.length - 1].strike + step / 2,
      ...t.axis,
      splitLine: { show: false },
      axisLabel: { ...t.axis.axisLabel, hideOverlap: true, showMinLabel: false, showMaxLabel: false, formatter: (v: number) => int(v) },
    },
    yAxis: { type: "value", name: "₹ Cr", nameTextStyle: { color: t.text, fontSize: 11 }, ...t.axis, axisLabel: { ...t.axis.axisLabel, formatter: crore } },
    series: [
      {
        ...bar("Calls", "call", callC),
        markLine: {
          silent: true,
          symbol: "none",
          data: marks.map((m, i) => ({
            xAxis: m.at,
            lineStyle: { color: colors[m.tone], type: m.tone === "fg" ? "solid" : "dashed", width: 1, opacity: 0.8 },
            // stagger the labels so neighbouring lines don't collide
            label: { formatter: m.label, color: colors[m.tone], fontFamily: t.mono, fontSize: 10, distance: i % 2 ? 14 : 2 },
          })),
        },
      },
      bar("Puts", "put", putC),
      ...(cumulative
        ? [{ name: "Running net", type: "line", data: rows.map((r, i) => [r.strike, running[i]]), symbol: "none", lineStyle: { color: t.amber, width: 2 }, itemStyle: { color: t.amber } }]
        : []),
    ],
  }
}
