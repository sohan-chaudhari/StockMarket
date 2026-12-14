import { useState, type ReactNode } from "react"
import {
  flexRender,
  getCoreRowModel,
  getSortedRowModel,
  useReactTable,
  type ColumnDef,
  type RowData,
  type SortingState,
} from "@tanstack/react-table"
import { ArrowDown, ArrowUp } from "lucide-react"
import { cn } from "@/lib/utils"

declare module "@tanstack/react-table" {
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  interface ColumnMeta<TData extends RowData, TValue> {
    align?: "left" | "right" | "center"
    className?: string
  }
}

/** Dense, sortable, sticky-header table (TanStack Table). Columns align right unless meta.align says otherwise. */
export function DataTable<T>({
  data,
  columns,
  onRowClick,
  rowClassName,
  empty = "Nothing to show yet.",
  maxHeight,
  initialSort = [],
  label,
}: {
  data: T[]
  columns: ColumnDef<T>[]
  onRowClick?: (row: T) => void
  rowClassName?: (row: T) => string | undefined
  empty?: ReactNode
  maxHeight?: number
  initialSort?: SortingState
  label: string
}) {
  const [sorting, setSorting] = useState<SortingState>(initialSort)
  // eslint-disable-next-line react-hooks/incompatible-library
  const table = useReactTable({
    data,
    columns,
    state: { sorting },
    onSortingChange: setSorting,
    getCoreRowModel: getCoreRowModel(),
    getSortedRowModel: getSortedRowModel(),
  })
  const align = (a?: string) => (a === "left" ? "text-left" : a === "center" ? "text-center" : "text-right")

  return (
    <div className="ui-scroll w-full overflow-auto" style={{ maxHeight }}>
      <table className="w-full border-collapse text-[13px]" aria-label={label}>
        <thead className="sticky top-0 z-[1] bg-background">
          {table.getHeaderGroups().map((g) => (
            <tr key={g.id}>
              {g.headers.map((h) => {
                const meta = h.column.columnDef.meta
                const sorted = h.column.getIsSorted()
                const content = flexRender(h.column.columnDef.header, h.getContext())
                return (
                  <th
                    key={h.id}
                    aria-sort={sorted === "asc" ? "ascending" : sorted === "desc" ? "descending" : undefined}
                    className={cn("t-micro h-7 border-b border-border px-2 font-medium whitespace-nowrap", align(meta?.align))}
                  >
                    {h.column.getCanSort() ? (
                      <button type="button" onClick={h.column.getToggleSortingHandler()} className="inline-flex items-center gap-1 hover:text-foreground">
                        {content}
                        {sorted === "asc" && <ArrowUp className="size-3" />}
                        {sorted === "desc" && <ArrowDown className="size-3" />}
                      </button>
                    ) : (
                      content
                    )}
                  </th>
                )
              })}
            </tr>
          ))}
        </thead>
        <tbody>
          {table.getRowModel().rows.map((r) => (
            <tr
              key={r.id}
              onClick={onRowClick ? () => onRowClick(r.original) : undefined}
              onKeyDown={onRowClick ? (e) => (e.key === "Enter" || e.key === " ") && (e.preventDefault(), onRowClick(r.original)) : undefined}
              tabIndex={onRowClick ? 0 : undefined}
              className={cn("h-8 border-b border-border hover:bg-[var(--row-hover)]", onRowClick && "cursor-pointer", rowClassName?.(r.original))}
            >
              {r.getVisibleCells().map((c) => (
                <td key={c.id} className={cn("px-2 whitespace-nowrap", align(c.column.columnDef.meta?.align), c.column.columnDef.meta?.className)}>
                  {flexRender(c.column.columnDef.cell, c.getContext())}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
      {data.length === 0 && <p className="t-body py-8 text-center text-secondary-text">{empty}</p>}
    </div>
  )
}
