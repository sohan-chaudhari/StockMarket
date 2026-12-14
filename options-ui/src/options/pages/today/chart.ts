/** lightweight-charts setup and the optional layers drawn on top of the candles. */
import {
  CandlestickSeries,
  ColorType,
  LineStyle,
  TickMarkType,
  createChart,
  createSeriesMarkers,
  type IChartApi,
  type ISeriesApi,
  type Time,
} from "lightweight-charts"
import { alpha, token } from "@/lib/theme"
import type { Levels } from "@/options/shared/levels"
import type { Candle, Zone } from "./candles"
import type { Signal } from "./data"
import { zonePrimitive } from "./zonePrimitive"

/** plan = entry, stop, target 1; walls = ceiling and floor; targets = targets 2 and 3. */
export type Layer = "plan" | "walls" | "targets" | "zones" | "gaps"

export const ist = (t: number, o: Intl.DateTimeFormatOptions) =>
  new Date(t * 1000).toLocaleString("en-IN", {
    timeZone: "Asia/Kolkata",
    hour12: false,
    ...o,
  })
const clock = (t: number) => ist(t, { hour: "2-digit", minute: "2-digit" })

export function makeChart(el: HTMLElement) {
  const border = token("--border-default")
  const grid = {
    color: alpha(token("--text-primary"), 0.06),
    style: LineStyle.Dotted,
  }
  const cross = {
    color: token("--border-strong"),
    labelBackgroundColor: token("--bg-elevated"),
  }
  const chart = createChart(el, {
    autoSize: true,
    layout: {
      background: { type: ColorType.Solid, color: "transparent" },
      textColor: token("--text-secondary"),
      fontFamily: token("--font-mono"),
      fontSize: 11,
      attributionLogo: false,
    },
    grid: { vertLines: grid, horzLines: grid },
    rightPriceScale: { borderColor: border },
    timeScale: {
      borderColor: border,
      timeVisible: true,
      secondsVisible: false,
      rightOffset: 4,
      tickMarkFormatter: (t: Time, type: TickMarkType) =>
        type === TickMarkType.Time || type === TickMarkType.TimeWithSeconds
          ? clock(t as number)
          : ist(t as number, { day: "numeric", month: "short" }),
    },
    localization: {
      timeFormatter: (t: Time) =>
        ist(t as number, {
          day: "numeric",
          month: "short",
          hour: "2-digit",
          minute: "2-digit",
        }),
    },
    crosshair: { vertLine: cross, horzLine: cross },
    // The mouse wheel is left to the page; drag to pan, drag an axis or pinch to zoom.
    handleScroll: { mouseWheel: false, vertTouchDrag: false },
    handleScale: { mouseWheel: false },
  })
  const up = token("--market-green")
  const down = token("--market-red")
  const series = chart.addSeries(CandlestickSeries, {
    upColor: up,
    downColor: down,
    wickUpColor: up,
    wickDownColor: down,
    borderVisible: false,
    priceLineStyle: LineStyle.Dotted,
  })
  return { chart, series }
}

export function drawLayers(
  chart: IChartApi,
  series: ISeriesApi<"Candlestick">,
  {
    bars,
    layers,
    levels,
    zones,
    signal,
    showSignal = true,
  }: {
    bars: Candle[]
    layers: Layer[]
    levels: Levels
    zones: Zone[]
    signal: Signal
    /** false on live candles: the model call is still sample data and would sit on real prices */
    showSignal?: boolean
  }
) {
  const green = token("--market-green")
  const red = token("--market-red")
  const fg = token("--text-primary")
  const callOi = token("--oi-call")
  const putOi = token("--oi-put")
  const muted = token("--text-muted")
  const wanted: {
    price: number
    title: string
    color: string
    style: LineStyle
  }[] = []
  if (layers.includes("walls"))
    wanted.push(
      { price: levels.ceiling, title: "Ceiling", color: callOi, style: LineStyle.LargeDashed },
      { price: levels.floor, title: "Floor", color: putOi, style: LineStyle.LargeDashed }
    )
  if (layers.includes("plan") && signal.stop) {
    wanted.push(
      { price: signal.spotAt, title: "Entry", color: fg, style: LineStyle.Solid },
      { price: signal.stop.index, title: "Stop", color: red, style: LineStyle.Dashed },
      { price: signal.targets[0].index, title: "Target 1", color: green, style: LineStyle.Dotted }
    )
  }
  if (layers.includes("targets") && signal.stop)
    signal.targets.slice(1).forEach((t, i) =>
      wanted.push({ price: t.index, title: `Target ${i + 2}`, color: green, style: LineStyle.Dotted })
    )

  const lines = wanted.map((l) =>
    series.createPriceLine({
      price: l.price,
      title: l.title,
      color: l.color,
      lineStyle: l.style,
      lineWidth: 1,
      axisLabelVisible: true,
      axisLabelColor: token("--bg-elevated"),
      axisLabelTextColor: fg,
    })
  )

  const snap = (t: number) => bars.reduce((a, b) => (b.time <= t ? b.time : a), bars[0].time)
  const tint = { buy: green, sell: red, gap: muted }
  const shown = zones.filter((z) => layers.includes(z.kind === "gap" ? "gaps" : "zones"))
  const prim = zonePrimitive(
    chart,
    series,
    shown.map((z) => ({
      ...z,
      from: snap(z.from),
      fill: alpha(tint[z.kind], 0.14),
      text: tint[z.kind],
    })),
    token("--font-heading")
  )
  series.attachPrimitive(prim)

  const markers = createSeriesMarkers(series, showSignal ? [
    {
      time: snap(signal.ts) as Time,
      position: signal.type === "PE" ? "aboveBar" : "belowBar",
      shape: signal.type === "PE" ? "arrowDown" : signal.type === "CE" ? "arrowUp" : "circle",
      color: signal.type === "PE" ? red : signal.type === "CE" ? green : muted,
      text: signal.type ? "Call" : "Wait",
    },
  ] : [])

  // Keep the drawn levels on screen, not just the candles.
  series.applyOptions({
    autoscaleInfoProvider: (
      orig: () => {
        priceRange: { minValue: number; maxValue: number }
      } | null
    ) => {
      const r = orig()
      if (!r || !wanted.length) return r
      const ps = wanted.map((l) => l.price)
      return {
        ...r,
        priceRange: {
          minValue: Math.min(r.priceRange.minValue, ...ps),
          maxValue: Math.max(r.priceRange.maxValue, ...ps),
        },
      }
    },
  })

  return () => {
    lines.forEach((l) => series.removePriceLine(l))
    series.detachPrimitive(prim)
    markers.detach()
  }
}
