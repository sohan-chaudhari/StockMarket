import { useEffect, useMemo, useRef, useState } from "react"
import type { IChartApi, ISeriesApi, Time } from "lightweight-charts"
import { RotateCcw } from "lucide-react"
import { FilterMulti, FilterSelect } from "@/components/tv/controls"
import { Button } from "@/components/ui/button"
import { num } from "@/lib/format"
import type { Levels } from "@/options/shared/levels"
import { aggregate, type Candle, type Timeframe, type Zone } from "./candles"
import { drawLayers, ist, makeChart, type Layer } from "./chart"
import { isLiveFeed, liveCandles, useLiveVersion } from "@/data/live"
import type { Signal } from "./data"

export const LAYERS: { value: Layer; label: string }[] = [
  { value: "plan", label: "Entry, stop and target 1" },
  { value: "walls", label: "Ceiling and floor" },
  { value: "targets", label: "Targets 2 and 3" },
  { value: "zones", label: "Buy and sell zones" },
  { value: "gaps", label: "Gap zones" },
]

export const DEFAULT_LAYERS: Layer[] = ["plan", "walls"]

const ZONE_HELP: Record<Zone["kind"], string> = {
  buy: "where buyers stepped in strongly before",
  sell: "where sellers pushed price down before",
  gap: "price jumped past it and may come back to fill it",
}

/** How many candles each timeframe shows when first opened. */
const WINDOW: Record<Timeframe, number> = { "5m": 90, "15m": 90, "1h": 70 }

export const TIMEFRAMES: { value: Timeframe; label: string }[] = [
  { value: "5m", label: "5 minutes" },
  { value: "15m", label: "15 minutes" },
  { value: "1h", label: "1 hour" },
]

export function CandleChart({
  symbol,
  candles,
  zones,
  levels,
  signal,
  showTitle = true,
  compact = false,
  tf: tfProp,
  layers: layersProp,
  resetKey = 0,
}: {
  showTitle?: boolean
  /** Panel mode: no toolbar rows (the panel header holds the controls) and OHLC as an overlay legend. */
  compact?: boolean
  /** Controlled timeframe and layers, when the controls live outside the chart. */
  tf?: Timeframe
  layers?: Layer[]
  /** Bump to reset the visible range. */
  resetKey?: number
  symbol: string
  candles: Candle[]
  zones: Zone[]
  levels: Levels
  signal: Signal
}) {
  const box = useRef<HTMLDivElement>(null)
  const api = useRef<{
    chart: IChartApi
    series: ISeriesApi<"Candlestick">
  } | null>(null)
  const [tfOwn, setTf] = useState<Timeframe>("5m")
  const [layersOwn, setLayers] = useState<Layer[]>(DEFAULT_LAYERS)
  const tf = tfProp ?? tfOwn
  // Real 5m candles from the backend (the dashboard's source), last one moving with the live
  // price. The sample candles stay only as a fallback. On live candles the sample model call
  // (entry/stop/targets, zones, marker) is not drawn: only the real chain levels are.
  useLiveVersion()
  const live = liveCandles(symbol)
  const isLive = !!live && live.length > 0
  // Live feed on but the real candles not in yet (the first load takes a few seconds):
  // draw nothing rather than the sample day, which would show a wrong date and price.
  const waiting = isLiveFeed() && !isLive
  candles = isLive ? live : waiting ? [] : candles
  zones = isLive || waiting ? [] : zones
  const layers = (layersProp ?? layersOwn).filter((l) => !(isLive || waiting) || l === "walls")
  const [hover, setHover] = useState<number | null>(null)
  const [reset, setReset] = useState(0)
  const bars = useMemo(() => aggregate(candles, tf), [candles, tf])

  // Create the chart once. autoSize keeps it filling the pane as the window resizes.
  useEffect(() => {
    const { chart, series } = makeChart(box.current!)
    chart.subscribeCrosshairMove((p) => setHover(typeof p.time === "number" ? p.time : null))
    api.current = { chart, series }
    return () => {
      api.current = null
      chart.remove()
    }
  }, [])

  // Candles, then the visible range. The range is set only when the view changes (index,
  // timeframe, selected call, reset), so live updates every few seconds don't yank the
  // chart back while the user is scrolling through history.
  const viewKey = `${symbol}|${tf}|${isLive ? "live" : signal.id}|${reset}|${resetKey}`
  const viewSet = useRef("")
  useEffect(() => {
    const { chart, series } = api.current!
    series.setData(bars.map((b) => ({ ...b, time: b.time as Time })))
    if (viewSet.current === viewKey) return
    viewSet.current = viewKey
    const width = box.current!.clientWidth || 600
    const n = Math.min(WINDOW[tf], Math.max(30, Math.floor(width / 7)))
    const last = bars.length - 1
    let at = 0
    if (isLive) at = last // live: open on the latest candle
    else while (at < last && bars[at + 1].time <= signal.ts) at++
    const to = Math.min(last + 4, Math.max(at + n * 0.35, n - 1))
    chart.timeScale().setVisibleLogicalRange({ from: to - n, to })
    chart.priceScale("right").applyOptions({ autoScale: true })
  }, [bars, viewKey, tf, isLive, signal.ts])

  // Layers: price lines, zones and the marker where the call was made.
  useEffect(() => {
    const { chart, series } = api.current!
    const undraw = drawLayers(chart, series, { bars, layers, levels, zones, signal, showSignal: !isLive && !waiting })
    // On unmount the chart is already gone, and its lines with it.
    return () => {
      if (api.current) undraw()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bars.length, layers.join(), levels, zones, signal, isLive, waiting])

  const bar = bars.find((b) => b.time === hover) ?? bars[bars.length - 1]
  const tone = bar && bar.close >= bar.open ? "ui-text-green" : "ui-text-red"
  const shownZones = zones.filter((z) => layers.includes(z.kind === "gap" ? "gaps" : "zones"))
  const last = candles[candles.length - 1]

  const ohlc = !bar ? (
    <span>Loading live candles…</span>
  ) : (
    <>
      <span>{ist(bar.time, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}</span>
      {(["open", "high", "low", "close"] as const).map((k) => (
        <span key={k}>
          {k[0].toUpperCase()} <span className={tone}>{num(bar[k])}</span>
        </span>
      ))}
    </>
  )
  const plot = (
    <div
      ref={box}
      role="img"
      aria-label={`${symbol} ${tf} candle chart. Last price ${last ? num(last.close) : "loading"}, floor ${levels.floor}, ceiling ${levels.ceiling}.`}
      className="absolute inset-0 min-w-0"
    />
  )

  if (compact) {
    return (
      <div className="relative min-h-0 min-w-0 flex-1">
        {plot}
        {/* TradingView-style legend: sits over the chart's top-left corner and never takes a row. */}
        <p className="ui-mono pointer-events-none absolute left-1 top-0.5 z-[2] flex flex-wrap gap-x-2 rounded-[3px] bg-background/70 px-1 text-[11px] leading-4 text-secondary-text">
          <span className="font-semibold text-foreground">
            {symbol} · {tf}
          </span>
          {ohlc}
        </p>
      </div>
    )
  }

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      <div className="flex flex-wrap items-center justify-between gap-2 pb-1">
        {showTitle ? <h2 className="t-h3">{symbol} price</h2> : <span />}
        <div className="flex flex-wrap items-center gap-2">
          <FilterSelect label="Candle timeframe" value={tf} onChange={setTf} options={TIMEFRAMES} />
          <FilterMulti
            label="Chart layers"
            summary={`Layers (${layers.length})`}
            min={0}
            values={layers}
            onChange={setLayers}
            options={LAYERS}
          />
          <Button variant="ghost" size="icon" aria-label="Reset chart view" onClick={() => setReset((n) => n + 1)}>
            <RotateCcw />
          </Button>
        </div>
      </div>
      <p className="ui-mono flex flex-wrap gap-x-3 pb-1 text-[12px] text-secondary-text">{ohlc}</p>
      <div className="relative min-h-[260px] flex-1">{plot}</div>
      {shownZones.length > 0 && (
        <p className="t-micro truncate pt-1 font-normal">
          {shownZones.map((z) => (
            <span key={`${z.kind}-${z.label}`} title={ZONE_HELP[z.kind]} className="mr-4 inline-block">
              <span className={z.kind === "buy" ? "ui-text-green" : z.kind === "sell" ? "ui-text-red" : "text-secondary-text"}>
                {z.label}
              </span>{" "}
              <span className="ui-mono">
                {Math.round(z.low).toLocaleString("en-IN")} to {Math.round(z.high).toLocaleString("en-IN")}
              </span>
            </span>
          ))}
        </p>
      )}
    </div>
  )
}
