import type { EChartsCoreOption } from "echarts/core"
import { chartTheme } from "@/components/tv/EChart"
import type { ChainRow, Leg } from "@/data/mock"
import { int, oiShort } from "@/lib/format"
import { alpha, token } from "@/lib/theme"
import { signedOi } from "../common"

export type Measure = "total" | "change"

/** Share of the largest bar kept empty in the middle, so the strike labels sit clear of the bars. */
const GUTTER = 0.14

/**
 * Row position of the index on a category axis whose strikes run high to low (row 0 at the top).
 * Between two strikes this is fractional, so the index line lands at its true level, not on a strike.
 */
export function rowOf(strikesDesc: number[], spot: number): number {
  if (strikesDesc.length < 2) return 0
  for (let i = 0; i < strikesDesc.length - 1; i++) {
    const hi = strikesDesc[i]
    const lo = strikesDesc[i + 1]
    if (spot <= hi && spot >= lo) return i + (hi - spot) / (hi - lo)
  }
  return spot > strikesDesc[0] ? 0 : strikesDesc.length - 1
}

export interface WallsArgs {
  rows: ChainRow[]
  spot: number
  symbol: string
  measure: Measure
  ceiling: number
  floor: number
}

/** Horizontal butterfly: calls grow left (--oi-call), puts grow right (--oi-put), strikes sit in the middle. */
export function wallsOption({ rows, spot, symbol, measure, ceiling, floor }: WallsArgs): EChartsCoreOption {
  const t = chartTheme()
  const callColor = token("--oi-call")
  const putColor = token("--oi-put")
  const desc = [...rows].sort((a, b) => b.strike - a.strike)
  const cats = desc.map((r) => String(r.strike))
  const value = (leg: Leg) => (measure === "total" ? leg.oi : leg.oiChg)
  const max = Math.max(1, ...desc.flatMap((r) => [Math.abs(value(r.ce)), Math.abs(value(r.pe))]))
  const gutter = max * GUTTER
  const byStrike = new Map(desc.map((r) => [r.strike, r]))
  const row = rowOf(
    desc.map((r) => r.strike),
    spot,
  )

  // the three biggest bars per side get a value label
  const topThree = (side: "ce" | "pe") => new Set([...desc].sort((a, b) => Math.abs(value(b[side])) - Math.abs(value(a[side]))).slice(0, 3).map((r) => r.strike))
  const picks = { ce: topThree("ce"), pe: topThree("pe") }

  const bars = (side: "ce" | "pe") => {
    const color = side === "ce" ? callColor : putColor
    const sign = side === "ce" ? -1 : 1
    return desc.map((r) => {
      const v = value(r[side])
      const removed = measure === "change" && v < 0
      const labelled = picks[side].has(r.strike) && v !== 0
      return {
        value: sign * Math.abs(v),
        itemStyle: removed ? { color: alpha(color, 0.08), borderColor: color, borderWidth: 1 } : { color: alpha(color, 0.75) },
        label: {
          show: labelled,
          // labels sit on the inner end of the bar, next to the gutter
          position: side === "ce" ? "insideRight" : "insideLeft",
          formatter: measure === "change" ? signedOi(v) : oiShort(Math.abs(v)),
          color: t.fg,
          fontFamily: t.mono,
          fontSize: 11,
          fontWeight: 600,
        },
      }
    })
  }

  const spacer = (name: string, sign: number) => ({
    name,
    type: "bar" as const,
    stack: "oi",
    silent: true,
    tooltip: { show: false },
    barWidth: "62%",
    itemStyle: { color: "transparent" },
    data: cats.map(() => sign * gutter),
  })

  // A wide faint line through the row marks resistance and support; it centres on the strike exactly.
  const rowMark = (strike: number, color: string) => ({
    yAxis: cats.indexOf(String(strike)),
    lineStyle: { color: alpha(color, 0.18), width: 24, type: "solid" as const, opacity: 1 },
    label: { show: false },
  })
  const marks = [
    ...(cats.includes(String(ceiling)) ? [rowMark(ceiling, callColor)] : []),
    ...(cats.includes(String(floor)) ? [rowMark(floor, putColor)] : []),
  ]

  return {
    grid: { left: 8, right: 12, top: 8, bottom: 8 },
    tooltip: {
      ...t.tooltip,
      trigger: "axis",
      axisPointer: { type: "shadow", shadowStyle: { color: "rgba(255,255,255,0.04)" } },
      formatter: (items: { axisValue: string }[]) => {
        const r = byStrike.get(Number(items[0]?.axisValue))
        if (!r) return ""
        const line = (name: string, leg: Leg, color: string) =>
          `<div><span style="color:${color}">■</span> ${name} <b>${oiShort(leg.oi)}</b> (${signedOi(leg.oiChg)} today)</div>`
        return `<div><b>Strike ${int(r.strike)}</b></div>${line("Calls", r.ce, callColor)}${line("Puts", r.pe, putColor)}`
      },
    },
    xAxis: {
      type: "value",
      min: -(max * 2.7 + gutter),
      max: max * 2.7 + gutter,
      show: false,
      splitLine: { show: false },
    },
    yAxis: {
      type: "category",
      data: cats,
      inverse: true,
      ...t.axis,
      axisLine: { show: false },
      splitLine: { show: false },
      axisLabel: {
        ...t.axis.axisLabel,
        align: "center",
        interval: 0,
        color: t.fg,
        formatter: (c: string) => {
          const k = Number(c)
          return k === ceiling ? `{ceil|${int(k)}}` : k === floor ? `{flr|${int(k)}}` : int(k)
        },
        rich: {
          ceil: { color: callColor, fontFamily: t.mono, fontSize: 11, fontWeight: 700 },
          flr: { color: putColor, fontFamily: t.mono, fontSize: 11, fontWeight: 700 },
        },
      },
    },
    series: [
      spacer("gutter left", -1),
      {
        name: "Calls",
        type: "bar",
        stack: "oi",
        barWidth: "62%",
        data: bars("ce"),
        markLine: {
          silent: true,
          symbol: "none",
          data: [...marks, { yAxis: row }],
          lineStyle: { color: t.fg, type: "dashed", width: 1, opacity: 0.8 },
          label: {
            show: true,
            position: "insideEndTop",
            formatter: `${symbol} ${int(spot)}`,
            color: t.fg,
            fontFamily: t.mono,
            fontSize: 11,
            fontWeight: 700,
            backgroundColor: token("--bg-popover"),
            padding: [2, 5],
          },
        },
      },
      spacer("gutter right", 1),
      { name: "Puts", type: "bar", stack: "oi", barWidth: "62%", data: bars("pe") },
    ],
  }
}
