import { useMemo } from "react"
import type { ColumnDef } from "@tanstack/react-table"
import { DataTable } from "@/components/tv/DataTable"
import type { ChainRow, OptType } from "@/data/mock"
import { int, num, oiShort, signed, toneClass } from "@/lib/format"
import { cn } from "@/lib/utils"
import { Term } from "@/options/Term"
import { BarNumber, BUILD, buildDirection, classify, sideName, sideTone, signedOi, type Build } from "../common"

interface Wall {
  strike: number
  side: OptType
  oi: number
  oiChg: number
  share: number
  away: number
  build: Build
}

/** The five biggest call strikes and five biggest put strikes. Sortable; this table is the view's one scroll. */
export function WallsTable({ chain, spot }: { chain: ChainRow[]; spot: number }) {
  const rows = useMemo(() => {
    const top = (side: OptType): Wall[] => {
      const key = side === "CE" ? "ce" : "pe"
      const total = chain.reduce((s, r) => s + r[key].oi, 0)
      return [...chain]
        .sort((a, b) => b[key].oi - a[key].oi)
        .slice(0, 5)
        .map((r) => ({ strike: r.strike, side, oi: r[key].oi, oiChg: r[key].oiChg, share: (r[key].oi / total) * 100, away: r.strike - spot, build: classify(r[key].oiChg, r[key].chg) }))
    }
    return [...top("CE"), ...top("PE")]
  }, [chain, spot])

  const columns = useMemo<ColumnDef<Wall>[]>(() => {
    const max = Math.max(...rows.map((r) => r.oi))
    return [
      { accessorKey: "strike", header: "Strike", meta: { align: "left" }, cell: ({ row }) => <span className="ui-mono font-semibold">{int(row.original.strike)}</span> },
      { accessorKey: "side", header: "Type", meta: { align: "left" }, cell: ({ row }) => <span className={sideTone(row.original.side)}>{sideName(row.original.side)}</span> },
      { accessorKey: "oi", header: "OI", cell: ({ row }) => <BarNumber value={row.original.oi} max={max} side={row.original.side} text={oiShort(row.original.oi)} /> },
      { accessorKey: "oiChg", header: "Change today", cell: ({ row }) => <span className={cn("ui-mono", toneClass(row.original.oiChg))}>{signedOi(row.original.oiChg)}</span> },
      { accessorKey: "share", header: "Share of side", cell: ({ row }) => <span className="ui-mono">{num(row.original.share, 1)}%</span> },
      { accessorKey: "away", header: "From index", cell: ({ row }) => <span className="ui-mono">{signed(row.original.away, 0)} pts</span> },
      {
        accessorKey: "build",
        header: "What traders did",
        meta: { align: "left" },
        cell: ({ row }) => {
          const d = buildDirection(row.original.build, row.original.side)
          return (
            <span className={d === "up" ? "ui-text-green" : d === "down" ? "ui-text-red" : ""} title={BUILD[row.original.build].meaning}>
              {BUILD[row.original.build].label}
            </span>
          )
        },
      },
    ]
  }, [rows])

  return (
    <>
      <DataTable data={rows} columns={columns} label="Biggest open-interest strikes" initialSort={[{ id: "oi", desc: true }]} />
      <p className="t-micro mt-2 font-normal">
        <Term k="OI">OI</Term> is in contracts: L = lakh, Cr = crore. Green or red is what that build-up is often read as for the index.
      </p>
    </>
  )
}
