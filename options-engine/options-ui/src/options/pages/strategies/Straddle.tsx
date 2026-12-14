import { useMemo, useState } from "react"
import type { ColumnDef } from "@tanstack/react-table"
import { Maximize2, X } from "lucide-react"
import { toast } from "sonner"
import { PillTabs } from "@/components/tv/controls"
import { DataTable } from "@/components/tv/DataTable"
import { EChart } from "@/components/tv/EChart"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Switch } from "@/components/ui/switch"
import { int, num, pct, signed, toneClass } from "@/lib/format"
import { cn } from "@/lib/utils"
import { useOptions } from "@/options/context"
import { ComboPicker, MAX_COMBOS, type Mode } from "./ComboPicker"
import { atmOf, newLegId, quote } from "./math"
import { WINDOWS, comboLabel, parseCombo, premiumSeries, runningMean, spotPath, type Combo, type Window } from "./straddle"
import { lineColor, premiumOption } from "./straddleOption"
import { useLoadIntoBuilder } from "./store"

interface Row {
  key: string
  combo: Combo
  color: string
  current: number
  high: number
  low: number
  average: number
  change: number
  changePct: number
}

export function Straddle() {
  const { u, expiry } = useOptions()
  const load = useLoadIntoBuilder()
  const atm = atmOf(u)
  const [mode, setMode] = useState<Mode>("straddle")
  const [picked, setPicked] = useState<Record<Mode, string[]>>(() => ({
    straddle: [`${atm}:${atm}`, `${atm + 2 * u.step}:${atm + 2 * u.step}`],
    strangle: [`${atm + 4 * u.step}:${atm - 4 * u.step}`],
  }))
  const [window, setWindow] = useState<Window>("0")
  const [showAverage, setShowAverage] = useState(true)
  const [expanded, setExpanded] = useState(false)

  const selected = picked[mode]
  const setSelected = (v: string[]) => setPicked((p) => ({ ...p, [mode]: v }))
  const path = useMemo(() => spotPath(u, window), [u, window])
  const series = useMemo(
    () =>
      selected.map((key) => {
        const combo = parseCombo(key)
        return { key, combo, values: premiumSeries(u, expiry, combo, path) }
      }),
    [selected, u, expiry, path],
  )

  const option = useMemo(
    () => premiumOption(path, series.map((s) => ({ name: comboLabel(s.combo), values: s.values, average: showAverage ? runningMean(s.values) : undefined })), u.symbol),
    [path, series, showAverage, u.symbol],
  )

  const rows: Row[] = series.map((s, i) => {
    const current = s.values[s.values.length - 1]
    const first = s.values[0]
    return {
      key: s.key,
      combo: s.combo,
      color: lineColor(i),
      current,
      high: Math.max(...s.values),
      low: Math.min(...s.values),
      average: s.values.reduce((a, b) => a + b, 0) / s.values.length,
      change: current - first,
      changePct: ((current - first) / first) * 100,
    }
  })
  const richest = rows.length ? rows.reduce((a, b) => (b.current > a.current ? b : a)) : null

  const trade = (r: Row, side: "BUY" | "SELL") => {
    const leg = (type: "CE" | "PE", strike: number) => ({ id: newLegId(), side, type, strike, lots: 1, price: quote(u, expiry, strike, type), expiryId: expiry.id })
    const kind = r.combo.ce === r.combo.pe ? "Straddle" : "Strangle"
    const name = `${side === "BUY" ? "Long" : "Short"} ${kind} ${comboLabel(r.combo)}`
    load({ name, legs: [leg("CE", r.combo.ce), leg("PE", r.combo.pe)] })
    toast.success(`${name} loaded into the builder`)
  }

  const price = (v: number) => <span className="ui-mono">{num(v)}</span>
  const columns: ColumnDef<Row>[] = [
    {
      id: "name",
      header: "Combination",
      accessorFn: (r) => r.combo.ce,
      meta: { align: "left" },
      cell: ({ row }) => (
        <span className="ui-mono inline-flex items-center gap-2">
          <span className="size-2 rounded-full" style={{ background: row.original.color }} aria-hidden="true" />
          {comboLabel(row.original.combo)}
        </span>
      ),
    },
    { accessorKey: "current", header: "Current", cell: (c) => <b className="ui-mono">{num(c.row.original.current)}</b> },
    { accessorKey: "high", header: "High", cell: (c) => price(c.row.original.high) },
    { accessorKey: "low", header: "Low", cell: (c) => price(c.row.original.low) },
    { accessorKey: "average", header: "Average", cell: (c) => price(c.row.original.average) },
    { accessorKey: "change", header: "Change", cell: ({ row }) => <span className={cn("ui-mono", toneClass(row.original.change))}>{signed(row.original.change)}</span> },
    { accessorKey: "changePct", header: "Change %", cell: ({ row }) => <span className={cn("ui-mono", toneClass(row.original.changePct))}>{pct(row.original.changePct)}</span> },
    {
      id: "be",
      header: "Seller keeps money between",
      enableSorting: false,
      cell: ({ row }) => (
        <span className="ui-mono text-secondary-text">
          {int(row.original.combo.pe - row.original.current)} – {int(row.original.combo.ce + row.original.current)}
        </span>
      ),
    },
    {
      id: "actions",
      header: "Open in builder",
      enableSorting: false,
      cell: ({ row }) => (
        <span className="inline-flex items-center gap-1">
          <Button variant="ghost" size="sm" className="bg-up-soft text-up hover:bg-up-soft hover:text-up" onClick={() => trade(row.original, "BUY")}>
            Buy
          </Button>
          <Button variant="ghost" size="sm" className="bg-down-soft text-down hover:bg-down-soft hover:text-down" onClick={() => trade(row.original, "SELL")}>
            Sell
          </Button>
          <Button variant="ghost" size="icon-sm" aria-label={`Remove ${comboLabel(row.original.combo)}`} onClick={() => setSelected(selected.filter((k) => k !== row.original.key))}>
            <X />
          </Button>
        </span>
      ),
    },
  ]

  const title = `Combined premium · ${u.symbol} ${expiry.label}`

  return (
    <>
      <div className="flex min-h-0 flex-1 flex-col">
        <div className="flex shrink-0 items-center gap-3 border-b border-border pb-2">
          <div className="flex min-w-0 flex-1 flex-nowrap items-center gap-3 overflow-x-auto pb-0.5 [scrollbar-width:none]">
            <ComboPicker mode={mode} onMode={setMode} selected={selected} onChange={setSelected} />
            <label className="t-label flex shrink-0 cursor-pointer items-center gap-2 text-secondary-text">
              <Switch checked={showAverage} onCheckedChange={setShowAverage} />
              Average
            </label>
          </div>
          <PillTabs<Window> size="sm" label="History window" value={window} onChange={setWindow} options={WINDOWS} />
          <Button variant="ghost" size="icon-sm" aria-label="Enlarge chart" title="Enlarge chart" disabled={!series.length} onClick={() => setExpanded(true)}>
            <Maximize2 />
          </Button>
        </div>

        <div className="flex min-h-0 flex-1 flex-col gap-2 pt-2">
          <p className="t-micro shrink-0 truncate">{title} · compare up to {MAX_COMBOS}</p>
          {series.length === 0 ? (
            <p className="t-body py-12 text-center text-secondary-text">Tick a {mode === "straddle" ? "strike" : "width"} above to draw its combined price.</p>
          ) : (
            <>
              <div className="flex min-h-[260px] flex-1 flex-col">
                <EChart option={option} height="100%" className="h-full min-h-[260px]" label={`Combined premium over time for ${series.length} ${mode} combinations, with ${u.symbol} level`} />
              </div>
              {richest && (
                <p className="t-body shrink-0 truncate text-secondary-text">
                  <span className="ui-mono text-foreground">{comboLabel(richest.combo)}</span> costs the most right now at <span className="ui-mono text-foreground">{num(richest.current)}</span>,{" "}
                  {richest.change >= 0 ? "up" : "down"} <span className="ui-mono">{Math.abs(richest.changePct).toFixed(1)}%</span> over this window.
                </p>
              )}
            </>
          )}
          <div className="ov-pane max-h-[34%] shrink-0 overflow-auto border-t border-border pt-1">
            <DataTable data={rows} columns={columns} label="Straddle and strangle comparison" empty="Nothing selected yet." />
          </div>
        </div>
      </div>

      <Dialog open={expanded} onOpenChange={setExpanded}>
        <DialogContent className="w-[calc(100vw-2rem)] max-w-[1400px] sm:max-w-[1400px]">
          <DialogHeader>
            <DialogTitle className="t-h3 pr-8">{title}</DialogTitle>
            <DialogDescription>Combined call and put price with the index level.</DialogDescription>
          </DialogHeader>
          <EChart option={option} height="70svh" label="Enlarged combined premium chart" />
        </DialogContent>
      </Dialog>
    </>
  )
}
