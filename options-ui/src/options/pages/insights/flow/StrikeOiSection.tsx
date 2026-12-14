import { useMemo, useState } from "react"
import type { ColumnDef } from "@tanstack/react-table"
import { Button } from "@/components/ui/button"
import { FilterMulti, PillTabs } from "@/components/tv/controls"
import { DataTable } from "@/components/tv/DataTable"
import { chartTheme, EChart } from "@/components/tv/EChart"
import type { OptType } from "@/data/mock"
import { int, num, oiShort, toneClass } from "@/lib/format"
import { cn } from "@/lib/utils"
import { useOptions } from "@/options/context"
import { Card, istTime, sideName, signedOi } from "../common"
import type { Session } from "../data/session"
import { useKept } from "@/options/shared/useKept"

interface Snap {
  strike: number
  color: string
  oi: number
  change: number
  ltp: number
}

/** OI per picked strike through the day, with a replay slider. Values table folds away behind a button. */
export function StrikeOiCard({ session, start }: { session: Session; start: number }) {
  const { u, read } = useOptions()
  const atm = Math.round(u.spot / u.step) * u.step
  const near = useMemo(() => session.strikes.filter((k) => Math.abs(k.strike - atm) <= 8 * u.step), [session, atm, u.step])
  const [side, setSide] = useKept<OptType>(`strikeoi.side.${u.symbol}`, "CE")
  const [picked, setPicked] = useKept(`strikeoi.picked.${u.symbol}`, () => [...new Set([read.support, atm, read.resistance])].sort((a, b) => a - b).map(String))
  const [scrub, setScrub] = useState<number | null>(null)
  const [showValues, setShowValues] = useState(false)

  const last = session.times.length - 1
  const at = scrub === null ? last : Math.max(start, scrub)
  const key = side === "CE" ? "ce" : "pe"
  const lines = useMemo(() => near.filter((k) => picked.includes(String(k.strike))), [near, picked])

  const colors = useMemo(() => {
    const t = chartTheme()
    return [t.blue, t.amber, t.red, t.green, t.info, t.fg, t.muted]
  }, [])

  const option = useMemo(() => {
    const t = chartTheme()
    const times = session.times.slice(start).map(istTime)
    return {
      grid: { ...t.grid, top: 12 },
      tooltip: { ...t.tooltip, trigger: "axis", valueFormatter: (v: number) => oiShort(v) },
      xAxis: { type: "category", boundaryGap: false, data: times, ...t.axis, splitLine: { show: false } },
      yAxis: { type: "value", scale: true, ...t.axis, axisLabel: { ...t.axis.axisLabel, formatter: (v: number) => oiShort(v) } },
      series: lines.map((k, i) => ({
        name: `${int(k.strike)} ${sideName(side).toLowerCase()}`,
        type: "line",
        data: k[key].oi.slice(start),
        symbol: "none",
        lineStyle: { color: colors[i % colors.length], width: 1.75 },
        itemStyle: { color: colors[i % colors.length] },
        markLine: i === 0 && at < last ? { silent: true, symbol: "none", label: { show: false }, lineStyle: { color: t.fg, opacity: 0.5 }, data: [{ xAxis: at - start }] } : undefined,
      })),
    }
  }, [session, start, lines, key, side, colors, at, last])

  const snaps: Snap[] = lines.map((k, i) => ({ strike: k.strike, color: colors[i % colors.length], oi: k[key].oi[at], change: k[key].oi[at] - k[key].oi[0], ltp: k[key].ltp[at] }))
  const top = snaps.length ? snaps.reduce((a, b) => (b.oi > a.oi ? b : a)) : null

  const columns: ColumnDef<Snap>[] = [
    {
      accessorKey: "strike",
      header: "Strike",
      meta: { align: "left" },
      cell: ({ row }) => (
        <span className="ui-mono inline-flex items-center gap-2 font-semibold">
          <span aria-hidden className="h-0.5 w-3 rounded-full" style={{ background: row.original.color }} />
          {int(row.original.strike)} {sideName(side)}
        </span>
      ),
    },
    { accessorKey: "oi", header: "OI", cell: ({ row }) => <span className="ui-mono">{int(row.original.oi)}</span> },
    { accessorKey: "change", header: "OI change", cell: ({ row }) => <span className={cn("ui-mono", toneClass(row.original.change))}>{signedOi(row.original.change)}</span> },
    { accessorKey: "ltp", header: "Premium", cell: ({ row }) => <span className="ui-mono">{num(row.original.ltp)}</span> },
  ]

  const hint = top
    ? `At ${istTime(session.times[at])}, ${int(top.strike)} holds the most ${sideName(side).toLowerCase()} OI: ${oiShort(top.oi)} (${signedOi(top.change)} since the open).`
    : "Pick strikes near the index."

  return (
    <Card
      className="min-h-0"
      title="OI by strike over time"
      hint={hint}
      actions={
        <>
          <PillTabs<OptType>
            size="sm"
            label="Calls or puts"
            value={side}
            onChange={setSide}
            options={[
              { value: "CE", label: "Calls" },
              { value: "PE", label: "Puts" },
            ]}
          />
          <FilterMulti
            label="Strikes to compare"
            summary={`${picked.length} ${picked.length === 1 ? "strike" : "strikes"}`}
            values={picked}
            onChange={setPicked}
            options={near.map((k) => ({ value: String(k.strike), label: int(k.strike), hint: k.strike === atm ? "ATM" : undefined }))}
          />
          <Button type="button" variant="ghost" size="sm" className="t-label text-secondary-text" aria-pressed={showValues} onClick={() => setShowValues((v) => !v)}>
            {showValues ? "Hide values" : "Values"}
          </Button>
        </>
      }
    >
      <EChart option={option} height="100%" className="h-full min-h-[200px] flex-1" label={`Open interest over time for the chosen ${sideName(side).toLowerCase()} strikes`} />
      <div className="mt-2 flex shrink-0 items-center gap-3">
        <label htmlFor="oi-replay" className="t-micro shrink-0">
          Replay
        </label>
        <input
          id="oi-replay"
          type="range"
          min={start}
          max={last}
          value={at}
          aria-valuetext={istTime(session.times[at])}
          onChange={(e) => setScrub(Number(e.target.value) >= last ? null : Number(e.target.value))}
          className="min-w-0 flex-1 cursor-pointer accent-[var(--brand-primary)]"
        />
        <span className="ui-mono w-20 shrink-0 text-right text-[13px]">
          {istTime(session.times[at])}
          {at === last && <span className="text-secondary-text"> close</span>}
        </span>
      </div>
      {showValues && (
        <div className="mt-2 shrink-0">
          <DataTable data={snaps} columns={columns} label={`Open interest at ${istTime(session.times[at])}`} empty="Pick at least one strike near the index." maxHeight={150} />
        </div>
      )}
    </Card>
  )
}
