import type { ColumnDef } from "@tanstack/react-table"
import { DataTable } from "@/components/tv/DataTable"
import { int, toneClass } from "@/lib/format"
import { cn } from "@/lib/utils"
import { DetailPopover, rupeeCr } from "../common"
import type { StrikeValue } from "../data/dealer"

type Row = StrikeValue & { net: number }

const money = (v: number) => <span className={cn("ui-mono", toneClass(v))}>{rupeeCr(v, 2)}</span>

const columns: ColumnDef<Row>[] = [
  { accessorKey: "strike", header: "Strike", meta: { align: "left" }, cell: ({ row }) => <span className="ui-mono font-semibold">{int(row.original.strike)}</span> },
  { accessorKey: "call", header: "Calls", cell: ({ row }) => money(row.original.call) },
  { accessorKey: "put", header: "Puts", cell: ({ row }) => money(row.original.put) },
  { accessorKey: "net", header: "Net", cell: ({ row }) => money(row.original.net) },
]

/** The strike numbers behind the chart, opened from a button rather than shown under it. */
export function StrikeTableButton({ rows, label }: { rows: StrikeValue[]; label: string }) {
  return (
    <DetailPopover label="Strike table">
      <DataTable data={rows.map((r) => ({ ...r, net: r.call + r.put }))} columns={columns} label={label} maxHeight={360} />
    </DetailPopover>
  )
}
