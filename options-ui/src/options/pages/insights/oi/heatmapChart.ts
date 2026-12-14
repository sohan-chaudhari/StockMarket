import type { EChartsCoreOption } from "echarts/core"
import { chartTheme } from "@/components/tv/EChart"
import { int } from "@/lib/format"
import { alpha, token } from "@/lib/theme"
import { istTime, signedOi } from "../common"
import type { StrikePath } from "../data/session"

/**
 * Index line on top; below it a strike x time grid sharing the same time axis.
 * Each cell is change in OI since the open: put change minus call change.
 * Positive (amber) = put-heavy, negative (blue) = call-heavy, zero = neutral.
 */
export function timeOption(args: { strikes: StrikePath[]; times: number[]; spot: number[]; cols: number[] }): EChartsCoreOption {
  const { strikes, times, spot, cols } = args
  const t = chartTheme()
  const callColor = token("--oi-call")
  const putColor = token("--oi-put")
  const neutral = token("--bg-elevated")
  const desc = [...strikes].sort((a, b) => b.strike - a.strike)
  const xs = cols.map((i) => istTime(times[i]))
  const change = (k: StrikePath, i: number) => k.pe.oi[i] - k.pe.oi[0] - (k.ce.oi[i] - k.ce.oi[0])
  const data: [number, number, number][] = []
  desc.forEach((k, y) => cols.forEach((i, x) => data.push([x, y, change(k, i)])))
  const max = Math.max(1, ...data.map((d) => Math.abs(d[2])))

  return {
    grid: [
      { left: 72, right: 96, top: 10, height: "34%" },
      { left: 72, right: 96, top: "52%", bottom: 26 },
    ],
    tooltip: {
      ...t.tooltip,
      trigger: "item",
      formatter: (p: { seriesIndex: number; dataIndex: number; value: number[] }) => {
        if (p.seriesIndex === 1) return `${xs[p.dataIndex]}<br/>Index <b>${int(spot[cols[p.dataIndex]])}</b>`
        const [x, y, v] = p.value
        const k = desc[y]
        return `<b>Strike ${int(k.strike)}</b> · ${xs[x]}<br/>Put OI change ${signedOi(k.pe.oi[cols[x]] - k.pe.oi[0])}<br/>Call OI change ${signedOi(k.ce.oi[cols[x]] - k.ce.oi[0])}<br/>Net <b>${signedOi(v)}</b> (${v >= 0 ? "put-heavy" : "call-heavy"})`
      },
    },
    xAxis: [
      { type: "category", gridIndex: 0, data: xs, show: false },
      { type: "category", gridIndex: 1, data: xs, ...t.axis, splitLine: { show: false } },
    ],
    yAxis: [
      { type: "value", gridIndex: 0, scale: true, ...t.axis, axisLabel: { ...t.axis.axisLabel, formatter: (v: number) => int(v) } },
      { type: "category", gridIndex: 1, data: desc.map((k) => int(k.strike)), inverse: true, ...t.axis, splitLine: { show: false } },
    ],
    visualMap: {
      type: "continuous",
      seriesIndex: 0,
      dimension: 2,
      min: -max,
      max,
      calculable: false,
      orient: "vertical",
      right: 4,
      top: "52%",
      bottom: 26,
      itemWidth: 10,
      text: ["Put-heavy", "Call-heavy"],
      textStyle: { color: t.text, fontFamily: t.mono, fontSize: 11 },
      inRange: { color: [alpha(callColor, 0.95), alpha(callColor, 0.45), neutral, alpha(putColor, 0.45), alpha(putColor, 0.95)] },
    },
    series: [
      {
        name: "Change since open",
        type: "heatmap",
        xAxisIndex: 1,
        yAxisIndex: 1,
        data,
        itemStyle: { borderColor: t.strong, borderWidth: 1 },
        label: { show: true, color: t.fg, fontFamily: t.mono, fontSize: 10, formatter: (p: { value: number[] }) => signedOi(p.value[2]) },
        emphasis: { itemStyle: { borderColor: t.fg } },
      },
      {
        name: "Index",
        type: "line",
        xAxisIndex: 0,
        yAxisIndex: 0,
        data: cols.map((i) => spot[i]),
        symbol: "circle",
        symbolSize: 4,
        lineStyle: { color: t.fg, width: 1.5 },
        itemStyle: { color: t.fg },
        z: 5,
      },
    ],
  }
}
