import type {
  IChartApi,
  IPrimitivePaneRenderer,
  IPrimitivePaneView,
  ISeriesApi,
  ISeriesPrimitive,
  Time,
} from "lightweight-charts"

export interface ZoneBox {
  low: number
  high: number
  from: number // bar time already snapped to the visible timeframe
  label: string
  fill: string
  text: string
}

type Target = Parameters<IPrimitivePaneRenderer["draw"]>[0]

/** Shaded price bands from their starting candle to the right edge, drawn behind the candles. */
export function zonePrimitive(
  chart: IChartApi,
  series: ISeriesApi<"Candlestick">,
  boxes: ZoneBox[],
  font: string
): ISeriesPrimitive<Time> {
  let requestUpdate: (() => void) | undefined
  const renderer: IPrimitivePaneRenderer = {
    draw(target: Target) {
      target.useBitmapCoordinateSpace(({ context, horizontalPixelRatio: hr, verticalPixelRatio: vr }) => {
        const ts = chart.timeScale()
        const right = ts.width() * hr
        for (const b of boxes) {
          const x = ts.timeToCoordinate(b.from as Time)
          const yHigh = series.priceToCoordinate(b.high)
          const yLow = series.priceToCoordinate(b.low)
          if (x === null || yHigh === null || yLow === null) continue
          const x1 = Math.round(x * hr)
          const y1 = Math.round(yHigh * vr)
          const y2 = Math.round(yLow * vr)
          context.fillStyle = b.fill
          context.fillRect(x1, y1, Math.max(0, right - x1), Math.max(1, y2 - y1))
          context.fillStyle = b.text
          context.font = `600 ${Math.round(11 * vr)}px ${font}`
          context.textBaseline = "top"
          context.fillText(b.label, x1 + 6 * hr, y1 + 4 * vr)
        }
      })
    },
  }
  const view: IPrimitivePaneView = { renderer: () => renderer }
  return {
    attached(params) {
      requestUpdate = params.requestUpdate
    },
    detached() {
      requestUpdate = undefined
    },
    updateAllViews() {
      requestUpdate?.()
    },
    paneViews: () => [view],
  }
}
