import { useMemo, useState } from "react"
import type { ColumnDef } from "@tanstack/react-table"
import { DataTable } from "@/components/tv/DataTable"
import { FilterSelect, PillTabs } from "@/components/tv/controls"
import { Section, Signal } from "@/components/tv/layout"
import type { MarketRead, Underlying } from "@/data/mock"
import { inr, num } from "@/lib/format"
import { cn } from "@/lib/utils"
import { Term } from "../../Term"
import { WANT_TEXT, coreRows, expiryById, expiryOptions, fullChain, marksOf, rankStrikes, shortDate, wantFor, type Pick, type Want } from "./data"
import { RowActions, StrikeName } from "./shared"
import type { AddToBuilder, ShowInChain } from "./types"
import { useWidth } from "./useWidth"

const SUMMARY: Record<Want, string> = {
  rise: "calls to buy if you think the index goes up",
  fall: "puts to buy if you think the index goes down",
  decay: "far strikes to sell and collect premium while the index stays in range. Selling needs margin and the loss can be large",
}

function ScoreBar({ score, compact }: { score: number; compact: boolean }) {
  return (
    <span className="inline-flex items-center justify-end gap-2">
      <span className={cn("h-1.5 overflow-hidden rounded-full bg-[var(--bg-elevated)]", compact ? "w-8" : "w-16")} aria-hidden>
        <span className={cn("block h-full rounded-full", score >= 70 ? "bg-up" : score >= 50 ? "bg-[var(--brand-highlight)]" : "bg-[var(--text-muted)]")} style={{ width: `${score}%` }} />
      </span>
      <span className="ui-mono w-6 text-right font-semibold">{score}</span>
    </span>
  )
}

export function BestStrikes({
  u,
  bias,
  tone,
  expiryId,
  onExpiry,
  onAdd,
  onShow,
}: {
  u: Underlying
  bias: MarketRead["bias"]
  tone: MarketRead["tone"]
  expiryId: string
  onExpiry: (id: string) => void
  onAdd: AddToBuilder
  onShow: ShowInChain
}) {
  /** null = follow the market read. */
  const [chosen, setChosen] = useState<Want | null>(null)
  const want = chosen ?? wantFor(bias)
  const [setBox, width] = useWidth()
  const wide = width >= 1060
  const medium = width >= 720
  const tight = width < 520

  const picks = useMemo(() => {
    const core = coreRows(u, fullChain(u, expiryById(expiryId)))
    return rankStrikes(u, core, want, marksOf(core)).slice(0, 10)
  }, [u, expiryId, want])

  const columns: ColumnDef<Pick>[] = [
    ...(tight
      ? []
      : [{ id: "rank", header: "Rank", accessorKey: "rank", meta: { align: "left" as const }, cell: ({ row }) => <span className="ui-mono text-secondary-text">{row.original.rank}</span> } satisfies ColumnDef<Pick>]),
    {
      id: "strike",
      header: "Strike",
      accessorKey: "strike",
      meta: { align: "left", className: "py-1" },
      cell: ({ row }) => (
        <span className="flex flex-col">
          <StrikeName strike={row.original.strike} type={row.original.type} />
          {!wide && <span className={cn("text-[11px] leading-snug whitespace-normal text-secondary-text", tight ? "max-w-[120px]" : "max-w-[180px]")}>{row.original.why[0]}</span>}
        </span>
      ),
    },
    ...(medium
      ? [
          {
            id: "want",
            header: "What you want",
            enableSorting: false,
            meta: { align: "left" as const },
            cell: ({ row }) => (
              <span>
                {row.original.side === "BUY" ? "Buy" : "Sell"} <span className="text-secondary-text">· {WANT_TEXT[want]}</span>
              </span>
            ),
          } satisfies ColumnDef<Pick>,
          {
            id: "delta",
            header: "Delta",
            accessorFn: (p) => Math.abs(p.delta),
            cell: ({ row }) => (
              <span className="ui-mono">
                {num(row.original.delta)}
                {wide && <span className="block text-[11px] text-secondary-text">moves ₹{num(Math.abs(row.original.delta))} per point</span>}
              </span>
            ),
          } satisfies ColumnDef<Pick>,
        ]
      : []),
    { id: "score", header: tight ? "Match" : "Match score", accessorKey: "score", cell: ({ row }) => <ScoreBar score={row.original.score} compact={tight} /> },
    { id: "premium", header: "Premium", accessorKey: "premium", cell: ({ row }) => <span className="ui-mono">{num(row.original.premium)}</span> },
    ...(medium
      ? [
          {
            id: "lot",
            header: "1 lot",
            accessorFn: (p) => p.premium * u.lotSize,
            cell: ({ row }) => (
              <span className="ui-mono">
                {inr(row.original.premium * u.lotSize, 0)}
                <span className="block text-[11px] text-secondary-text">{row.original.side === "BUY" ? "you pay" : "you receive"}</span>
              </span>
            ),
          } satisfies ColumnDef<Pick>,
        ]
      : []),
    ...(wide
      ? [
          {
            id: "why",
            header: "Why",
            enableSorting: false,
            meta: { align: "left" as const, className: "py-1.5" },
            cell: ({ row }) => <span className="block max-w-[380px] min-w-[240px] text-[12px] leading-snug whitespace-normal text-secondary-text">{row.original.why.slice(0, 3).join(". ")}.</span>,
          } satisfies ColumnDef<Pick>,
        ]
      : []),
    {
      id: "actions",
      header: "Add",
      enableSorting: false,
      cell: ({ row }) => {
        const p = row.original
        return (
          <RowActions
            strike={p.strike}
            type={p.type}
            sides={[p.side]}
            onSide={(side) => onAdd({ expiryId, side, type: p.type, strike: p.strike, price: p.premium })}
            onShow={() => onShow(expiryId, p.strike, p.type)}
          />
        )
      },
    },
  ]

  return (
    <Section
      title="Best strikes"
      hint="Strikes ranked by how well they suit what you expect the index to do."
      actions={
        <>
          <PillTabs
            size="sm"
            label="What you expect"
            value={want}
            onChange={setChosen}
            options={(["rise", "fall", "decay"] as const).map((w) => ({ value: w, label: WANT_TEXT[w] }))}
          />
          <FilterSelect label="Expiry" value={expiryId} onChange={onExpiry} options={expiryOptions()} />
        </>
      }
    >
      <p className="t-body mb-3 text-secondary-text">
        <Signal tone={tone}>Market read: {bias}</Signal>
        <span className="ml-3">
          Showing {SUMMARY[want]} ({shortDate(expiryById(expiryId))}).
          {chosen && chosen !== wantFor(bias) && " This differs from the market read."}
        </span>
      </p>
      <div ref={setBox}>
        <DataTable
          key={want}
          label="Best strikes ranked by match score"
          data={picks}
          columns={columns}
          initialSort={[{ id: "score", desc: true }]}
          empty="No strikes fit this view for this expiry."
        />
      </div>
      <p className="t-micro mt-2 font-normal">
        Match score (0–100) weighs <Term k="Delta" />, the bid–ask gap, trading volume, time decay and where the most <Term k="OI" /> sits. It is a ranking aid, not advice.
      </p>
    </Section>
  )
}
