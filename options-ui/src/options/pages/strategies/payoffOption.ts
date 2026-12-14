import { chartTheme } from "@/components/tv/EChart"
import { int, signedInr } from "@/lib/format"
import { alpha } from "@/lib/theme"

export interface PayoffInput {
  lo: number
  hi: number
  /** Sample levels, sorted. */
  xs: number[]
  atExpiry: (price: number) => number
  onDate: (price: number) => number
  dateName: string
  spot: number
  whatIf: number
  breakevens: number[]
  oi: { strike: number; call: number; put: number }[]
  step: number
}

/** Green above ₹0, red below: a vertical gradient with a hard stop where the shape crosses zero. */
function split(values: number[], green: string, red: string) {
  const hi = Math.max(...values)
  const lo = Math.min(...values)
  const at = hi <= 0 ? 0 : lo >= 0 ? 1 : hi / (hi - lo)
  return {
    type: "linear" as const,
    x: 0,
    y: 0,
    x2: 0,
    y2: 1,
    colorStops: [
      { offset: 0, color: green },
      { offset: at, color: green },
      { offset: at, color: red },
      { offset: 1, color: red },
    ],
  }
}

export function payoffOption(p: PayoffInput) {
  const th = chartTheme()
  const expiry = p.xs.map((x) => [x, p.atExpiry(x)])
  const ys = expiry.map((d) => d[1])
  const maxOi = Math.max(1, ...p.oi.map((o) => Math.max(o.call, o.put)))

  const vline = (x: number, color: string, name: string, type: "solid" | "dashed" | "dotted", position = "end") => ({
    xAxis: x,
    lineStyle: { color, type, width: 1 },
    label: { formatter: name, color, fontFamily: th.mono, fontSize: 10, position },
  })

  return {
    grid: { left: 8, right: 12, top: 44, bottom: 8, containLabel: true },
    legend: { ...th.legend, left: 0, right: undefined, data: ["At expiry", p.dateName, ...(p.oi.length ? ["Call OI", "Put OI"] : [])] },
    tooltip: {
      ...th.tooltip,
      trigger: "axis",
      axisPointer: { type: "line", lineStyle: { color: th.strong } },
      formatter: (params: { axisValue?: number | string }[] | { axisValue?: number | string }) => {
        const x = Number((Array.isArray(params) ? params[0] : params)?.axisValue)
        if (!Number.isFinite(x)) return ""
        const row = (label: string, v: number) =>
          `<div style="display:flex;justify-content:space-between;gap:16px"><span>${label}</span><b style="color:${v >= 0 ? th.green : th.red}">${signedInr(v, 0)}</b></div>`
        const oi = p.oi.find((o) => Math.abs(o.strike - x) <= p.step / 2)
        return (
          `<div>Index ${int(x)} (${(((x - p.spot) / p.spot) * 100).toFixed(1)}%)</div>` +
          row("At expiry", p.atExpiry(x)) +
          row(p.dateName, p.onDate(x)) +
          (oi ? `<div style="color:${th.text}">${int(oi.strike)} · call OI ${int(oi.call)} · put OI ${int(oi.put)}</div>` : "")
        )
      },
    },
    xAxis: {
      type: "value",
      min: p.lo,
      max: p.hi,
      ...th.axis,
      splitLine: { show: false },
      axisLabel: { ...th.axis.axisLabel, formatter: (v: number) => int(v), hideOverlap: true, showMinLabel: false, showMaxLabel: false },
    },
    yAxis: [
      { type: "value", scale: false, ...th.axis, axisLabel: { ...th.axis.axisLabel, formatter: (v: number) => `₹${int(v)}` } },
      // Open interest only uses the bottom third so it never hides the payoff.
      { type: "value", show: false, min: 0, max: maxOi * 3 },
    ],
    series: [
      {
        name: "At expiry",
        type: "line",
        data: expiry,
        showSymbol: false,
        z: 3,
        color: th.fg,
        lineStyle: { width: 2, color: split(ys, th.green, th.red) },
        areaStyle: {
          origin: 0,
          opacity: 1,
          color: split([...ys, 0], alpha(th.green, 0.16), alpha(th.red, 0.16)),
        },
        markLine: {
          silent: true,
          symbol: "none",
          animation: false,
          data: [
            { yAxis: 0, lineStyle: { color: th.strong, type: "solid", width: 1 }, label: { show: false } },
            vline(p.spot, th.fg, `Spot ${int(p.spot)}`, "dashed"),
            ...p.breakevens.filter((b) => b > p.lo && b < p.hi).map((b) => vline(b, th.amber, `BE ${int(b)}`, "dotted", "insideEndTop")),
            ...(Math.abs(p.whatIf - p.spot) > 1 ? [vline(p.whatIf, th.blue, `What if ${int(p.whatIf)}`, "solid", "insideMiddleTop")] : []),
          ],
        },
      },
      {
        name: p.dateName,
        type: "line",
        data: p.xs.map((x) => [x, p.onDate(x)]),
        showSymbol: false,
        z: 4,
        color: th.blue,
        lineStyle: { width: 1.5, type: "dashed" },
      },
      ...(p.oi.length
        ? [
            { name: "Call OI", type: "bar", yAxisIndex: 1, barWidth: 4, color: alpha(th.blue, 0.55), data: p.oi.map((o) => [o.strike, o.call]) },
            { name: "Put OI", type: "bar", yAxisIndex: 1, barWidth: 4, color: alpha(th.red, 0.55), data: p.oi.map((o) => [o.strike, o.put]) },
          ]
        : []),
    ],
  }
}
