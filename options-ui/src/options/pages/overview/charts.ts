import type { EChartsCoreOption } from "echarts/core"
import { chartTheme } from "@/components/tv/EChart"
import type { ChainRow, Leg } from "@/data/mock"
import { int, num, oiShort } from "@/lib/format"
import { alpha, token } from "@/lib/theme"
import { istTime, signedOi } from "../insights/common"
import type { FlowDay } from "../insights/data/market"
import type { Session } from "../insights/data/session"
import type { Skew } from "../insights/data/vol"
import type { Measure } from "../insights/oi/wallsChart"

/**
 * Overview charts. Each one is told its pixel size, so label count, gaps and fonts are chosen
 * to fit whatever size the user drags the panel to: nothing overlaps, at any size.
 */
export interface Box {
  w: number
  h: number
}

const SMALL = 10
/** Category-axis label step so roughly `want` labels show across `n` points. */
const every = (n: number, want: number) => Math.max(0, Math.ceil(n / Math.max(2, want)) - 1)
const axisFont = (t: ReturnType<typeof chartTheme>) => ({ color: t.text, fontFamily: t.mono, fontSize: SMALL })
const compact = (v: number) => (Math.abs(v) >= 1000 ? `${(v / 1000).toFixed(Math.abs(v) >= 10000 ? 0 : 1)}k` : int(v))

/** How many strikes fit a panel of this height, one bar row each (odd, so the at-the-money strike sits in the middle). */
export function ladderRows(h: number) {
  const n = Math.max(7, Math.min(31, Math.floor((h - 26) / 17)))
  return n % 2 ? n : n - 1
}

/**
 * Open interest ladder: calls grow left, puts grow right, strikes read down the middle.
 * The biggest two bars on each side carry their value at the outer end, so it never sits on a strike label.
 */
export function oiLadderOption({
  rows,
  spot,
  symbol = "NIFTY",
  measure,
  ceiling,
  floor,
  box,
}: {
  rows: ChainRow[]
  spot: number
  /** Index name for the price tag on the index line. */
  symbol?: string
  measure: Measure
  ceiling: number
  floor: number
  box: Box
}): EChartsCoreOption {
  const t = chartTheme()
  const callC = token("--oi-call")
  const putC = token("--oi-put")
  const desc = [...rows].sort((a, b) => b.strike - a.strike)
  const cats = desc.map((r) => String(r.strike))
  const val = (leg: Leg) => (measure === "total" ? leg.oi : leg.oiChg)
  const max = Math.max(1, ...desc.flatMap((r) => [Math.abs(val(r.ce)), Math.abs(val(r.pe))]))

  // Gutter in data units that is ~27px wide on each side: room for a 6-digit strike label.
  const half = Math.max(80, (box.w - 16) / 2)
  const reach = 1.38 // bar room beyond the biggest bar, for its value label
  const gutter = (27 * reach * max) / (half - 27)
  const lim = reach * max + gutter
  const rowPx = (box.h - 26) / Math.max(1, cats.length)
  const barW = Math.max(4, Math.min(14, Math.round(rowPx * 0.62)))

  const top = (side: "ce" | "pe") =>
    new Set([...desc].sort((a, b) => Math.abs(val(b[side])) - Math.abs(val(a[side]))).slice(0, 2).map((r) => r.strike))
  const picks = { ce: top("ce"), pe: top("pe") }

  const bars = (side: "ce" | "pe") => {
    const color = side === "ce" ? callC : putC
    const sign = side === "ce" ? -1 : 1
    const wall = side === "ce" ? ceiling : floor
    return desc.map((r) => {
      const v = val(r[side])
      const unwound = measure === "change" && v < 0
      return {
        value: sign * Math.abs(v),
        itemStyle: unwound
          ? { color: alpha(color, 0.1), borderColor: alpha(color, 0.8), borderWidth: 1, borderType: "dashed" }
          : { color: alpha(color, r.strike === wall ? 0.95 : 0.62), borderRadius: side === "ce" ? [2, 0, 0, 2] : [0, 2, 2, 0] },
        label: {
          show: picks[side].has(r.strike) && v !== 0 && rowPx >= 11,
          // A call bar has negative width, so ECharts' "right" is its outer (left-hand) end.
          position: "right",
          distance: 3,
          formatter: measure === "change" ? signedOi(v) : oiShort(Math.abs(v)),
          color: t.fg,
          fontFamily: t.mono,
          fontSize: SMALL,
          fontWeight: 600,
        },
      }
    })
  }
  const spacer = (sign: number) => ({
    type: "bar" as const,
    stack: "oi",
    silent: true,
    tooltip: { show: false },
    barWidth: barW,
    itemStyle: { color: "transparent" },
    data: cats.map(() => sign * gutter),
  })

  // Index line between the two strikes it falls between; ceiling and floor rows get a faint band.
  let at = cats.length - 1
  for (let i = 0; i < desc.length - 1; i++) {
    if (spot <= desc[i].strike && spot >= desc[i + 1].strike) {
      at = i + (desc[i].strike - spot) / (desc[i].strike - desc[i + 1].strike)
      break
    }
  }
  if (desc.length && spot > desc[0].strike) at = 0
  const band = (strike: number, color: string) =>
    cats.includes(String(strike))
      ? [{ yAxis: cats.indexOf(String(strike)), lineStyle: { color: alpha(color, 0.13), width: Math.max(6, rowPx), type: "solid" as const } }]
      : []

  const byStrike = new Map(desc.map((r) => [String(r.strike), r]))
  return {
    animationDurationUpdate: 200,
    grid: { left: 4, right: 4, top: 18, bottom: 4 },
    legend: {
      top: 0,
      left: "center",
      itemGap: 14,
      itemWidth: 8,
      itemHeight: 8,
      selectedMode: false,
      textStyle: { color: t.text, fontSize: SMALL },
      data: [
        { name: "Calls", itemStyle: { color: callC } },
        { name: "Puts", itemStyle: { color: putC } },
      ],
    },
    tooltip: {
      ...t.tooltip,
      trigger: "axis",
      axisPointer: { type: "shadow", shadowStyle: { color: "rgba(255,255,255,0.04)" } },
      formatter: (items: { axisValue: string }[]) => {
        const r = byStrike.get(items[0]?.axisValue)
        if (!r) return ""
        const line = (name: string, leg: Leg, color: string) =>
          `<div><span style="color:${color}">■</span> ${name} <b>${oiShort(leg.oi)}</b> <span style="opacity:.7">(${signedOi(leg.oiChg)} today)</span></div>`
        const tag = r.strike === ceiling ? " · ceiling" : r.strike === floor ? " · floor" : ""
        return `<div><b>Strike ${int(r.strike)}</b>${tag}</div>${line("Calls", r.ce, callC)}${line("Puts", r.pe, putC)}`
      },
    },
    xAxis: { type: "value", min: -lim, max: lim, show: false },
    yAxis: {
      type: "category",
      data: cats,
      inverse: true,
      axisLine: { show: false },
      axisTick: { show: false },
      splitLine: { show: false },
      axisLabel: {
        align: "center",
        margin: 0,
        interval: rowPx >= 10 ? 0 : 1,
        fontFamily: t.mono,
        fontSize: rowPx >= 13 ? 11 : SMALL,
        color: t.text,
        formatter: (c: string) => {
          const k = Number(c)
          return k === ceiling ? `{c|${k}}` : k === floor ? `{f|${k}}` : String(k)
        },
        rich: {
          c: { color: callC, fontFamily: t.mono, fontSize: 11, fontWeight: 700 },
          f: { color: putC, fontFamily: t.mono, fontSize: 11, fontWeight: 700 },
        },
      },
    },
    series: [
      spacer(-1),
      {
        name: "Calls",
        type: "bar",
        stack: "oi",
        barWidth: barW,
        data: bars("ce"),
        markLine: {
          silent: true,
          symbol: "none",
          label: { show: false },
          data: [...band(ceiling, callC), ...band(floor, putC), {
              yAxis: at,
              lineStyle: { color: t.fg, type: "dashed", width: 1, opacity: 0.85 },
              // TradingView-style price tag on the index line
              label: { show: true, position: "middle", formatter: `${symbol} ${int(spot)}`, color: token("--text-inverse"), backgroundColor: t.fg, padding: [2, 6], borderRadius: 8, fontSize: SMALL, fontWeight: 600, fontFamily: t.mono },
            },
          ],
        },
      },
      spacer(1),
      { name: "Puts", type: "bar", stack: "oi", barWidth: barW, data: bars("pe") },
    ],
  }
}

/** Put-call ratio through the day (filled line, right axis) over a faint index line (left axis). */
export function pcrDayOption(s: Session, box: Box): EChartsCoreOption {
  const t = chartTheme()
  const idx = token("--text-secondary")
  const pcr = token("--brand-highlight")
  const times = s.times.map(istTime)
  const vals = s.pcrOi.map((v) => Number(v.toFixed(3)))
  const lo = Math.min(...vals, 1)
  const hi = Math.max(...vals, 1)
  const pad = Math.max(0.02, (hi - lo) * 0.15)
  return {
    grid: { left: 2, right: 2, top: 20, bottom: 0, containLabel: true },
    legend: {
      top: 0,
      left: 0,
      itemGap: 10,
      itemWidth: 10,
      itemHeight: 2,
      textStyle: { color: t.text, fontSize: SMALL },
      data: ["PCR", "Index"],
    },
    tooltip: {
      ...t.tooltip,
      trigger: "axis",
      formatter: (items: { axisValue: string; seriesName: string; value: number }[]) =>
        `<b>${items[0]?.axisValue}</b>` +
        items.map((i) => `<div>${i.seriesName} <b>${i.seriesName === "PCR" ? num(i.value, 2) : int(i.value)}</b></div>`).join(""),
    },
    xAxis: {
      type: "category",
      boundaryGap: false,
      data: times,
      axisLine: { lineStyle: { color: t.border } },
      axisTick: { show: false },
      axisLabel: { ...axisFont(t), interval: every(times.length, Math.floor(box.w / 64)), hideOverlap: true },
    },
    yAxis: [
      {
        type: "value",
        min: Number((lo - pad).toFixed(2)),
        max: Number((hi + pad).toFixed(2)),
        splitNumber: box.h > 200 ? 4 : 2,
        axisLabel: { ...axisFont(t), formatter: (v: number) => v.toFixed(2) },
        splitLine: { lineStyle: { color: "rgba(255,255,255,0.05)" } },
      },
      { type: "value", scale: true, show: false },
    ],
    series: [
      {
        name: "PCR",
        type: "line",
        data: vals,
        symbol: "none",
        smooth: 0.2,
        lineStyle: { color: pcr, width: 1.6 },
        itemStyle: { color: pcr },
        areaStyle: {
          color: {
            type: "linear",
            x: 0,
            y: 0,
            x2: 0,
            y2: 1,
            colorStops: [
              { offset: 0, color: alpha(pcr, 0.28) },
              { offset: 1, color: alpha(pcr, 0) },
            ],
          },
        },
        markLine: {
          silent: true,
          symbol: "none",
          lineStyle: { color: t.muted, type: "dashed", opacity: 0.7 },
          label: { show: false },
          data: [{ yAxis: 1 }],
        },
        z: 3,
      },
      { name: "Index", type: "line", yAxisIndex: 1, data: s.spot, symbol: "none", lineStyle: { color: idx, width: 1, opacity: 0.55 }, itemStyle: { color: idx }, z: 2 },
    ],
  }
}

/** Implied volatility across strikes: puts left of the money, calls right, the at-the-money level marked. */
export function smileOption(skew: Skew, spot: number, atmIv: number, box: Box): EChartsCoreOption {
  const t = chartTheme()
  const putC = token("--oi-put")
  const callC = token("--oi-call")
  const atm = skew.strikes.reduce((best, k, i) => (Math.abs(k - spot) < Math.abs(skew.strikes[best] - spot) ? i : best), 0)
  const fill = (c: string) => ({
    color: {
      type: "linear",
      x: 0,
      y: 0,
      x2: 0,
      y2: 1,
      colorStops: [
        { offset: 0, color: alpha(c, 0.22) },
        { offset: 1, color: alpha(c, 0) },
      ],
    },
  })
  const line = (name: string, data: (number | null)[], c: string) => ({
    name,
    type: "line",
    data: data.map((v) => (v === null ? null : Number(v.toFixed(2)))),
    symbol: "circle",
    symbolSize: 3,
    showSymbol: box.w > 300,
    smooth: 0.3,
    connectNulls: false,
    lineStyle: { color: c, width: 1.8 },
    itemStyle: { color: c },
    areaStyle: fill(c),
  })
  return {
    grid: { left: 2, right: 6, top: 20, bottom: 0, containLabel: true },
    legend: { top: 0, left: 0, itemGap: 10, itemWidth: 10, itemHeight: 2, textStyle: { color: t.text, fontSize: SMALL }, data: ["Put IV", "Call IV"] },
    tooltip: {
      ...t.tooltip,
      trigger: "axis",
      formatter: (items: { axisValue: string; seriesName: string; value: number | null }[]) =>
        `<b>Strike ${items[0]?.axisValue}</b>` +
        items.filter((i) => i.value != null).map((i) => `<div>${i.seriesName} <b>${num(i.value as number)}%</b></div>`).join(""),
    },
    xAxis: {
      type: "category",
      data: skew.strikes.map(String),
      axisLine: { lineStyle: { color: t.border } },
      axisTick: { show: false },
      axisLabel: { ...axisFont(t), interval: every(skew.strikes.length, Math.floor(box.w / 58)), hideOverlap: true },
    },
    yAxis: {
      type: "value",
      scale: true,
      splitNumber: box.h > 200 ? 4 : 2,
      axisLabel: { ...axisFont(t), formatter: (v: number) => `${Math.round(v)}%` },
      splitLine: { lineStyle: { color: "rgba(255,255,255,0.05)" } },
    },
    series: [
      {
        ...line("Put IV", skew.puts, putC),
        markLine: {
          silent: true,
          symbol: "none",
          lineStyle: { color: t.fg, type: "dashed", opacity: 0.45 },
          label: { show: false },
          data: [{ xAxis: atm }],
        },
        markPoint: {
          silent: true,
          symbol: "roundRect",
          symbolSize: [62, 16],
          symbolOffset: [0, -12],
          itemStyle: { color: token("--bg-popover"), borderColor: t.strong, borderWidth: 1 },
          label: { color: t.fg, fontFamily: t.mono, fontSize: SMALL, formatter: `ATM ${num(atmIv, 1)}%` },
          data: [{ coord: [atm, Number(atmIv.toFixed(2))] }],
        },
      },
      line("Call IV", skew.calls, callC),
    ],
  }
}

/** Foreign (FII) and domestic (DII) fund cash buying, one pair of bars per session, ₹ crore. */
export function fiiDiiOption(days: FlowDay[], box: Box): EChartsCoreOption {
  const t = chartTheme()
  const fiiC = token("--flow-fii")
  const diiC = token("--flow-dii")
  const bar = (name: string, key: "fii" | "dii", c: string) => ({
    name,
    type: "bar",
    barGap: "12%",
    barMaxWidth: 12,
    data: days.map((d) => ({
      value: Math.round(d[key]),
      itemStyle: { color: alpha(c, d[key] < 0 ? 0.5 : 0.9), borderRadius: d[key] < 0 ? [0, 0, 2, 2] : [2, 2, 0, 0] },
    })),
  })
  return {
    grid: { left: 2, right: 4, top: 20, bottom: 0, containLabel: true },
    legend: { top: 0, left: 0, itemGap: 10, itemWidth: 8, itemHeight: 8, textStyle: { color: t.text, fontSize: SMALL }, data: ["FII", "DII", "Net"] },
    tooltip: {
      ...t.tooltip,
      trigger: "axis",
      axisPointer: { type: "shadow", shadowStyle: { color: "rgba(255,255,255,0.04)" } },
      formatter: (items: { axisValue: string; seriesName: string; value: number }[]) =>
        `<b>${items[0]?.axisValue}</b>` +
        items.map((i) => `<div>${i.seriesName} <b>${i.value > 0 ? "+" : ""}₹${int(i.value)} Cr</b></div>`).join(""),
    },
    xAxis: {
      type: "category",
      data: days.map((d) => d.date),
      axisLine: { show: false },
      axisTick: { show: false },
      axisLabel: { ...axisFont(t), interval: every(days.length, Math.floor(box.w / 56)), hideOverlap: true },
    },
    yAxis: {
      type: "value",
      splitNumber: box.h > 200 ? 4 : 2,
      axisLabel: { ...axisFont(t), formatter: compact },
      splitLine: { lineStyle: { color: "rgba(255,255,255,0.05)" } },
    },
    series: [
      {
        ...bar("FII", "fii", fiiC),
        markLine: { silent: true, symbol: "none", label: { show: false }, lineStyle: { color: t.strong, type: "solid", width: 1 }, data: [{ yAxis: 0 }] },
      },
      bar("DII", "dii", diiC),
      {
        name: "Net",
        type: "line",
        data: days.map((d) => Math.round(d.fii + d.dii)),
        symbol: "circle",
        symbolSize: 4,
        lineStyle: { color: t.fg, width: 1, opacity: 0.6 },
        itemStyle: { color: t.fg },
        z: 4,
      },
    ],
  }
}

/** ATM straddle and a wider strangle (combined call + put price) through the day, index faint behind. */
export function straddleDayOption(d: { times: string[]; straddle: number[]; strangle: number[]; spot: number[]; names: [string, string] }, box: Box): EChartsCoreOption {
  const t = chartTheme()
  const a = token("--flow-fii")
  const b = token("--flow-dii")
  const idx = token("--text-secondary")
  // Same tags as the Straddle & Strangle page: filled price tag at the line end, outlined "Avg" tag.
  const tags = box.w > 200
  const avg = (xs: number[]) => xs.reduce((s, v) => s + v, 0) / Math.max(1, xs.length)
  const marks = [
    { key: "a-last", v: d.straddle[d.straddle.length - 1] ?? 0 },
    { key: "a-avg", v: avg(d.straddle) },
    { key: "b-last", v: d.strangle[d.strangle.length - 1] ?? 0 },
    { key: "b-avg", v: avg(d.strangle) },
  ].sort((x, y) => y.v - x.v)
  const all = [...d.straddle, ...d.strangle]
  const span = Math.max(1, Math.max(...all) - Math.min(...all))
  const plotH = Math.max(60, box.h - 40)
  const top = Math.max(...all)
  const nudge: Record<string, number> = {}
  let floor = -Infinity
  for (const m of marks) {
    const y = ((top - m.v) / span) * plotH // where the tag would sit, in px from the top
    const placed = Math.max(y, floor + 15) // keep ~15px between stacked tags
    nudge[m.key] = placed - y
    floor = placed
  }
  const tag = (color: string, offset: number) => ({
    backgroundColor: color,
    color: t.elevated,
    padding: [1, 4],
    borderRadius: 3,
    fontFamily: t.mono,
    fontSize: 10,
    fontWeight: 600,
    offset: [0, offset],
  })
  const line = (name: string, data: number[], color: string, fill: boolean, id: "a" | "b") => ({
    name,
    type: "line",
    data: data.map((v) => Number(v.toFixed(2))),
    symbol: "none",
    smooth: 0.2,
    lineStyle: { color, width: 1.6 },
    itemStyle: { color },
    endLabel: tags ? { show: true, distance: 6, ...tag(color, nudge[`${id}-last`]), formatter: (p: { value: number }) => num(p.value) } : undefined,
    areaStyle: fill ? { color, opacity: 0.08 } : undefined,
    markLine: tags
      ? {
          silent: true,
          symbol: "none",
          lineStyle: { color, type: "dashed", width: 1, opacity: 0.7 },
          label: {
            position: "end",
            distance: 6,
            ...tag(color, nudge[`${id}-avg`]),
            backgroundColor: t.elevated,
            borderColor: color,
            borderWidth: 1,
            color,
            fontWeight: 400,
            formatter: (p: { value: number }) => `Avg ${num(p.value)}`,
          },
          data: [{ type: "average" }],
        }
      : undefined,
  })
  return {
    grid: { left: 2, right: tags ? 74 : 2, top: 20, bottom: 0, containLabel: true },
    legend: { type: "scroll", pageIconSize: 8, pageTextStyle: { color: t.text, fontSize: 9 }, top: 0, left: 0, right: 0, itemGap: 10, itemWidth: 10, itemHeight: 2, textStyle: { color: t.text, fontSize: SMALL }, data: [...d.names] },
    tooltip: {
      ...t.tooltip,
      trigger: "axis",
      formatter: (items: { axisValue: string; seriesName: string; value: number }[]) =>
        `<b>${items[0]?.axisValue}</b>` + items.map((i) => `<div>${i.seriesName} <b>${i.seriesName === "Index" ? int(i.value) : "₹" + num(i.value)}</b></div>`).join(""),
    },
    xAxis: {
      type: "category",
      boundaryGap: false,
      data: d.times,
      axisLine: { lineStyle: { color: t.border } },
      axisTick: { show: false },
      axisLabel: { ...axisFont(t), interval: every(d.times.length, Math.floor(box.w / 64)), hideOverlap: true },
    },
    yAxis: [
      { type: "value", scale: true, splitNumber: box.h > 200 ? 4 : 2, axisLabel: { ...axisFont(t), formatter: (v: number) => compact(v) }, splitLine: { lineStyle: { color: "rgba(255,255,255,0.05)" } } },
      { type: "value", scale: true, show: false },
    ],
    series: [
      line(d.names[0], d.straddle, a, true, "a"),
      line(d.names[1], d.strangle, b, false, "b"),
      { name: "Index", type: "line", yAxisIndex: 1, data: d.spot, symbol: "none", lineStyle: { color: idx, width: 1, opacity: 0.35 }, itemStyle: { color: idx }, z: 0 },
    ],
  }
}
