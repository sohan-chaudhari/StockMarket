import { Fragment, useMemo } from "react"
import { ChevronDown, ChevronRight } from "lucide-react"
import type { ChainRow, Expiry, MarketRead, OptType, Side, Underlying } from "@/data/mock"
import { int, num } from "@/lib/format"
import { cn } from "@/lib/utils"
import { COLUMNS } from "./columns"
import { LIQUIDITY_BG, LIQUIDITY_TEXT, around, atmOf, coreRows, expectedMove, fullChain, legOf, liquidity, marksOf, shortDate, type Marks } from "./data"
import { StrikeDetail } from "./StrikeDetail"
import type { AddToBuilder, ColId, OpenStrike, Sides, StrikeRange } from "./types"

const ITM = "bg-[var(--chain-itm-strong)]"

function Dot({ row, type }: { row: ChainRow; type: OptType }) {
  const level = liquidity(legOf(row, type))
  const text = `${type === "CE" ? "Call" : "Put"}: ${LIQUIDITY_TEXT[level]}`
  return <span role="img" aria-label={text} title={text} className={cn("size-1.5 shrink-0 rounded-full", LIQUIDITY_BG[level])} />
}

function StrikeCell({ row, marks, sides, open, onOpen }: { row: ChainRow; marks: Marks; sides: Sides; open: boolean; onOpen: () => void }) {
  return (
    <td className="w-[84px] min-w-[84px] bg-[var(--tv-pill)]/45 px-1 text-center">
      <button type="button" onClick={onOpen} aria-expanded={open} aria-label={`Details for strike ${int(row.strike)}`} className="relative flex w-full flex-col items-center leading-none">
        <span className="flex items-center gap-1.5">
          {sides !== "PE" && <Dot row={row} type="CE" />}
          <b className="ui-mono text-[12.5px] font-semibold">{int(row.strike)}</b>
          {sides !== "CE" && <Dot row={row} type="PE" />}
        </span>
        <span className="flex gap-1.5 text-[9px] font-semibold empty:hidden">
          {row.strike === marks.ceiling && (
            <span className="text-[var(--oi-call)]" title="Most call OI: often read as where rallies slow">
              Ceiling
            </span>
          )}
          {row.strike === marks.floor && (
            <span className="text-[var(--oi-put)]" title="Most put OI: often read as where dips hold">
              Floor
            </span>
          )}
        </span>
      </button>
    </td>
  )
}

export function ExpiryGroup({
  u,
  expiry,
  columns,
  sides,
  range,
  collapsed,
  heat = false,
  open,
  width,
  onToggle,
  onOpen,
  onAdd,
  onBuilder,
}: {
  u: Underlying
  expiry: Expiry
  /** Kept for callers; strike ranking was removed with the Best strikes tab. */
  bias?: MarketRead["bias"]
  columns: ColId[]
  sides: Sides
  range: StrikeRange
  collapsed: boolean
  heat?: boolean
  open: OpenStrike | null
  width: number
  onToggle: () => void
  onOpen: (open: OpenStrike | null) => void
  onAdd: AddToBuilder
  onBuilder: () => void
}) {
  const { full, marks } = useMemo(() => {
    const full = fullChain(u, expiry)
    const core = coreRows(u, full)
    return { full, marks: marksOf(core) }
  }, [u, expiry])

  const rows = range === "all" ? full : around(u, full, Number(range))
  const maxOi = Math.max(1, ...rows.flatMap((r) => [...(sides !== "PE" ? [r.ce.oi] : []), ...(sides !== "CE" ? [r.pe.oi] : [])]))
  const maxVol = Math.max(1, ...rows.flatMap((r) => [r.ce.volume, r.pe.volume]))
  // Heat mode: shade by size on a square-root scale so small values still show.
  const shade = (v: number, max: number, type: OptType) =>
    `color-mix(in oklab, var(${type === "CE" ? "--oi-call" : "--oi-put"}) ${Math.round(6 + 56 * Math.sqrt(Math.max(0, v) / max))}%, transparent)`
  const atm = atmOf(u)
  const spotBefore = rows.find((r) => r.strike > u.spot)?.strike
  const span = columns.length * (sides === "both" ? 2 : 1) + 1
  const atmIv = full.find((r) => r.strike === atm)?.ce.iv ?? u.atmIv * 100
  const chgUnderPrice = !columns.includes("chg")
  const callColumns = [...columns].reverse()

  const cells = (row: ChainRow, type: OptType) => {
    const leg = legOf(row, type)
    const itm = type === "CE" ? row.strike < u.spot : row.strike > u.spot
    const isOpen = open?.expiryId === expiry.id && open.strike === row.strike && open.type === type
    const toggle = () => onOpen(isOpen ? null : { expiryId: expiry.id, strike: row.strike, type })
    return (type === "CE" ? callColumns : columns).map((id) => {
      const content = COLUMNS[id].render(leg, { type, maxOi, chgUnderPrice, heat })
      const heatBg = heat && id === "oi" ? shade(leg.oi, maxOi, type) : heat && id === "volume" ? shade(leg.volume, maxVol, type) : undefined
      return (
        <td
          key={`${type}-${id}`}
          onClick={toggle}
          style={heatBg ? { background: heatBg } : undefined}
          className={cn("cursor-pointer px-2 whitespace-nowrap", type === "CE" ? "text-right" : "text-left", itm && !heatBg && ITM)}
        >
          {id === "ltp" ? (
            <button
              type="button"
              aria-expanded={isOpen}
              aria-label={`${int(row.strike)} ${type} at ${num(leg.ltp)}, show details`}
              onClick={(e) => {
                e.stopPropagation()
                toggle()
              }}
              className={cn("w-full", type === "CE" ? "text-right" : "text-left")}
            >
              {content}
            </button>
          ) : (
            content
          )}
        </td>
      )
    })
  }

  const spotRow = (
    <tr data-spot aria-label={`${u.symbol} is at ${num(u.spot)}`}>
      <td colSpan={span} className="p-0">
        <div className="relative flex h-6 items-center">
          <span className="h-px flex-1 bg-[var(--tv-blue)]" />
          <span className="ui-mono rounded-full bg-[var(--tv-blue)] px-3 py-[3px] text-[12px] font-semibold whitespace-nowrap text-white shadow-[0_1px_3px_rgba(0,0,0,.4)]">
            {u.symbol} {num(u.spot)}
          </span>
          <span className="h-px flex-1 bg-[var(--tv-blue)]" />
        </div>
      </td>
    </tr>
  )

  return (
    <tbody>
      <tr className="border-b border-border bg-background">
        <td colSpan={span} className="p-0">
          <button type="button" onClick={onToggle} aria-expanded={!collapsed} className="sticky left-0 flex h-6 w-fit items-center gap-2 px-1.5 text-[12px] whitespace-nowrap">
            {collapsed ? <ChevronRight className="size-4" /> : <ChevronDown className="size-4" />}
            <span className="font-semibold">{shortDate(expiry)}</span>
            <span className="ui-mono rounded-[3px] bg-[var(--status-warning)]/15 px-1 text-[10px] font-semibold text-[var(--status-warning)]" title="Calendar days to expiry">{expiry.days} DTE</span>
            <span className="text-[11px] text-secondary-text">
              {expiry.kind} · ATM IV <span className="ui-mono">{num(atmIv, 1)}%</span> · Expected move <span className="ui-mono">±{int(expectedMove(u, expiry))}</span>
            </span>
          </button>
        </td>
      </tr>
      {!collapsed &&
        rows.map((row) => {
          const openHere = open?.expiryId === expiry.id && open.strike === row.strike ? open : null
          const defaultType: OptType = sides === "both" ? (row.strike >= u.spot ? "CE" : "PE") : sides
          return (
            <Fragment key={row.strike}>
              {row.strike === spotBefore && spotRow}
              <tr data-open={openHere ? true : undefined} className={cn("h-[30px] border-b border-border hover:bg-[var(--row-hover)]", openHere && "bg-[var(--bg-elevated)] shadow-[inset_0_0_0_1px_var(--oi-call)]")}>
                {sides !== "PE" && cells(row, "CE")}
                <StrikeCell
                  row={row}
                  marks={marks}
                  sides={sides}
                  open={!!openHere}
                  onOpen={() => onOpen(openHere ? null : { expiryId: expiry.id, strike: row.strike, type: defaultType })}
                />
                {sides !== "CE" && cells(row, "PE")}
              </tr>
              {openHere && (
                <tr className="border-b border-[var(--border-strong)]">
                  <td
                    colSpan={span}
                    className="p-0"
                    onKeyDown={(e) => {
                      if (e.key !== "Escape") return
                      e.preventDefault()
                      onOpen(null)
                    }}
                  >
                    {/* stays in view while the wide table scrolls sideways */}
                    <div className="sticky left-0 font-[family-name:var(--font-body)]" style={width ? { width } : undefined}>
                      <StrikeDetail
                        u={u}
                        expiry={expiry}
                        row={row}
                        type={openHere.type}
                        onType={(type) => onOpen({ ...openHere, type })}
                        onAdd={(side: Side) => onAdd({ expiryId: expiry.id, side, type: openHere.type, strike: row.strike, price: legOf(row, openHere.type).ltp })}
                        onBuilder={onBuilder}
                        onClose={() => onOpen(null)}
                      />
                    </div>
                  </td>
                </tr>
              )}
            </Fragment>
          )
        })}
    </tbody>
  )
}
