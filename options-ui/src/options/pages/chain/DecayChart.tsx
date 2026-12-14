import { useMemo } from "react"
import { EChart, chartTheme } from "@/components/tv/EChart"
import type { ChainRow, Expiry, OptType, Underlying } from "@/data/mock"
import { int, num } from "@/lib/format"
import { token } from "@/lib/theme"
import { decayedPremium, legOf } from "./data"

/** Premium day by day until expiry for the chosen contract, index held still. Fills its parent box. */
export function DecayChart({ u, expiry, row, type, day }: { u: Underlying; expiry: Expiry; row: ChainRow; type: OptType; day: number }) {
  const option = useMemo(() => {
    const t = chartTheme()
    const callC = token("--oi-call")
    const putC = token("--oi-put")
    const series = ([type] as const).map((side) => {
      const leg = legOf(row, side)
      const points: [number, number][] = []
      for (let i = 0; i <= 60; i++) {
        const d = (expiry.days * i) / 60
        points.push([d, decayedPremium(u, expiry, side, row.strike, leg, d)])
      }
      const color = side === "CE" ? callC : putC
      return {
        name: side === "CE" ? "Call" : "Put",
        type: "line",
        data: points,
        showSymbol: false,
        color,
        lineStyle: { width: 2 },
        areaStyle: { color: { type: "linear", x: 0, y: 0, x2: 0, y2: 1, colorStops: [{ offset: 0, color: `color-mix(in srgb, ${color} 28%, transparent)` }, { offset: 1, color: "transparent" }] } },
        endLabel: { show: true, formatter: (p: { value: [number, number] }) => `₹${num(p.value[1])}`, color, fontSize: 10, fontFamily: t.mono },
        ...(side === type
          ? {
              markLine: {
                silent: true,
                symbol: "none",
                data: [{ xAxis: day }],
                lineStyle: { color: t.amber, type: "dashed", width: 1 },
                label: { formatter: day >= expiry.days ? "Expiry" : `Day ${day}`, color: t.amber, fontSize: 10, fontFamily: t.mono },
              },
            }
          : {}),
      }
    })
    return {
      grid: { left: 4, right: 44, top: 14, bottom: 0, containLabel: true },
      tooltip: {
        ...t.tooltip,
        trigger: "axis",
        formatter: (p: { seriesName: string; value: [number, number] }[]) =>
          `${num(p[0].value[0], 1)} days from today<br/>${p.map((s) => `${s.seriesName} <b>₹${num(s.value[1])}</b>`).join("<br/>")}`,
      },
      xAxis: {
        type: "value",
        min: 0,
        max: expiry.days,
        ...t.axis,
        splitLine: { show: false },
        axisLabel: {
          ...t.axis.axisLabel,
          fontSize: 10,
          hideOverlap: true,
          formatter: (v: number) => (v === 0 ? "Today" : `+${num(v, 0)}d`),
        },
        minInterval: 1,
      },
      yAxis: { type: "value", position: "right", ...t.axis, axisLabel: { ...t.axis.axisLabel, fontSize: 10 } },
      series,
    }
  }, [u, expiry, row, type, day])

  return (
    <div className="relative h-full min-h-0 w-full">
      <EChart
        option={option}
        height="100%"
        className="absolute inset-0"
        label={`How the ${int(row.strike)} ${type} premium fades until expiry if the index stays still`}
      />
    </div>
  )
}
