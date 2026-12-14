import { useMemo, useState } from "react"
import { PillTabs } from "@/components/tv/controls"
import { EChart, chartTheme } from "@/components/tv/EChart"
import { blackScholes, type Expiry, type Leg, type OptType, type Underlying } from "@/data/mock"
import { int, num, signedInr } from "@/lib/format"
import { expectedMove, intrinsic } from "./data"

type Curve = "payoff" | "delta" | "gamma" | "theta" | "vega"

const CURVES: { value: Curve; label: string }[] = [
  { value: "payoff", label: "Payoff" },
  { value: "delta", label: "Delta" },
  { value: "gamma", label: "Gamma" },
  { value: "theta", label: "Theta" },
  { value: "vega", label: "Vega" },
]

const CAPTION: Record<Curve, string> = {
  payoff: "Profit or loss on 1 lot bought now, held to expiry, at each index level.",
  delta: "How much the premium moves per 1 index point, at each index level today.",
  gamma: "How fast delta changes. It peaks near the strike.",
  theta: "Money 1 lot loses per day from time passing, at each index level today.",
  vega: "Premium change for 1 point of IV, at each index level today.",
}

export function GreekChart({ u, expiry, strike, type, leg }: { u: Underlying; expiry: Expiry; strike: number; type: OptType; leg: Leg }) {
  const [curve, setCurve] = useState<Curve>("payoff")

  const option = useMemo(() => {
    const t = chartTheme()
    const move = Math.max(expectedMove(u, expiry) * 2.5, Math.abs(strike - u.spot) * 1.3)
    const lo = u.spot - move
    const hi = u.spot + move
    let points: [number, number][] = []
    for (let i = 0; i <= 100; i++) {
      const s = lo + ((hi - lo) * i) / 100
      const y =
        curve === "payoff"
          ? (intrinsic(type, s, strike) - leg.ltp) * u.lotSize
          : blackScholes(type, s, strike, expiry.days / 365, leg.iv / 100)[curve] * (curve === "theta" ? u.lotSize : 1)
      points.push([s, y])
    }
    // Add the exact breakeven so the green and red halves of the payoff meet on the zero line.
    if (curve === "payoff") {
      const be = type === "CE" ? strike + leg.ltp : strike - leg.ltp
      points = [...points.filter((p) => p[0] !== be), [be, 0] as [number, number]].sort((a, b) => a[0] - b[0])
    }
    const side = (keep: (y: number) => boolean) => points.map(([x, y]) => [x, keep(y) ? y : null])
    const show = (v: number) => (curve === "payoff" ? signedInr(v, 0) : num(v, curve === "gamma" ? 4 : 2))
    // Labels are nudged apart because "Now" and "Strike" are often only a few points from each other.
    const line = (x: number, name: string, color: string, nudge: number) => ({
      xAxis: x,
      lineStyle: { color, type: "dashed" as const, width: 1 },
      label: { formatter: name, color, fontSize: 10, fontFamily: t.mono, offset: [nudge, 0] },
    })
    return {
      grid: { ...t.grid, top: 20 },
      tooltip: {
        ...t.tooltip,
        trigger: "axis",
        formatter: (p: { value: [number, number | null] }[]) => {
          const hit = p.find((x) => x.value[1] != null)
          return hit ? `Index ${int(hit.value[0])}<br/><b>${show(hit.value[1]!)}</b>` : ""
        },
      },
      xAxis: { type: "value", min: lo, max: hi, ...t.axis, axisLabel: { ...t.axis.axisLabel, formatter: (v: number) => int(v), hideOverlap: true, showMinLabel: false, showMaxLabel: false }, splitLine: { show: false } },
      yAxis: { type: "value", scale: curve !== "payoff", position: "right", ...t.axis },
      series: [
        {
          type: "line",
          data: curve === "payoff" ? side((y) => y >= -0.001) : points,
          showSymbol: false,
          lineStyle: { width: 2 },
          color: curve === "payoff" ? t.green : t.blue,
          markLine: { silent: true, symbol: "none", data: [line(u.spot, "Now", t.fg, u.spot >= strike ? 16 : -16), line(strike, "Strike", t.amber, u.spot >= strike ? -20 : 20)] },
        },
        ...(curve === "payoff" ? [{ type: "line", data: side((y) => y <= 0.001), showSymbol: false, lineStyle: { width: 2 }, color: t.red }] : []),
      ],
    }
  }, [curve, u, expiry, strike, type, leg])

  return (
    <div className="min-w-0 border-t border-border pt-1.5">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <PillTabs size="sm" label="Curve shown in the chart" value={curve} onChange={setCurve} options={CURVES} />
        <p className="min-w-0 flex-1 truncate text-[11px] text-secondary-text" title={CAPTION[curve]}>{CAPTION[curve]}</p>
      </div>
      <EChart option={option} height={170} label={`${curve} curve for the ${strike} ${type}`} />
    </div>
  )
}
