import { useEffect, useRef } from "react"
import * as echarts from "echarts/core"
import { BarChart, GaugeChart, HeatmapChart, LineChart, PieChart, ScatterChart } from "echarts/charts"
import {
  DataZoomComponent,
  GridComponent,
  LegendComponent,
  MarkAreaComponent,
  MarkLineComponent,
  MarkPointComponent,
  TooltipComponent,
  VisualMapComponent,
} from "echarts/components"
import { CanvasRenderer } from "echarts/renderers"
import type { EChartsCoreOption } from "echarts/core"
import { token } from "@/lib/theme"
import { cn } from "@/lib/utils"

echarts.use([
  BarChart,
  GaugeChart,
  HeatmapChart,
  LineChart,
  PieChart,
  ScatterChart,
  DataZoomComponent,
  GridComponent,
  LegendComponent,
  MarkAreaComponent,
  MarkLineComponent,
  MarkPointComponent,
  TooltipComponent,
  VisualMapComponent,
  CanvasRenderer,
])

/** Shared LEVERAGE styling for axes, so every chart looks like one family. */
export function chartTheme() {
  const text = token("--text-secondary")
  const border = token("--border-default")
  const mono = token("--font-mono")
  const axis = {
    axisLine: { lineStyle: { color: border } },
    axisTick: { show: false },
    axisLabel: { color: text, fontFamily: mono, fontSize: 11 },
    splitLine: { lineStyle: { color: "rgba(255,255,255,0.06)", type: "dotted" as const } },
  }
  return {
    green: token("--market-green"),
    red: token("--market-red"),
    blue: token("--brand-highlight"),
    amber: token("--status-warning"),
    info: token("--status-info"),
    text,
    muted: token("--text-muted"),
    fg: token("--text-primary"),
    border,
    strong: token("--border-strong"),
    elevated: token("--bg-elevated"),
    mono,
    axis,
    grid: { left: 8, right: 12, top: 28, bottom: 8, containLabel: true },
    tooltip: {
      backgroundColor: token("--bg-popover"),
      borderColor: token("--border-strong"),
      borderWidth: 1,
      textStyle: { color: token("--text-primary"), fontFamily: mono, fontSize: 12 },
      confine: true,
    },
    legend: { top: 0, right: 0, itemWidth: 10, itemHeight: 10, textStyle: { color: text, fontFamily: mono, fontSize: 11 } },
  }
}

/**
 * Apache ECharts in a resizing box. `option` is built by the caller with `chartTheme()`;
 * memoise it, because a new object re-draws the chart.
 */
export function EChart({
  option,
  height = 280,
  className,
  label,
  onClick,
}: {
  option: EChartsCoreOption
  height?: number | string
  className?: string
  /** Accessible description of what the chart shows. */
  label: string
  onClick?: (params: { name: string; seriesName?: string; dataIndex: number }) => void
}) {
  const ref = useRef<HTMLDivElement>(null)
  const chart = useRef<echarts.ECharts | null>(null)
  const click = useRef(onClick)
  useEffect(() => {
    click.current = onClick
  }, [onClick])

  useEffect(() => {
    const el = ref.current!
    const c = echarts.init(el, undefined, { renderer: "canvas" })
    chart.current = c
    c.on("click", (p) => click.current?.(p as unknown as { name: string; seriesName?: string; dataIndex: number }))
    const ro = new ResizeObserver(() => c.resize())
    ro.observe(el)
    return () => {
      ro.disconnect()
      c.dispose()
      chart.current = null
    }
  }, [])

  useEffect(() => {
    // A bad option must never take the whole page down with it.
    try {
      chart.current?.setOption({ animationDuration: 250, backgroundColor: "transparent", ...option }, true)
    } catch (e) {
      console.error(`Chart "${label}" failed to draw`, e)
    }
  }, [option, label])

  return <div ref={ref} role="img" aria-label={label} className={cn("w-full min-w-0", className)} style={{ height }} />
}
