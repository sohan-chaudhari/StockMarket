import { useEffect, useMemo, useRef } from "react"
import { FilterMulti, MiniToggle } from "@/components/tv/controls"
import type { MarketRead, Underlying } from "@/data/mock"
import { int, num, oiShort } from "@/lib/format"
import { cn } from "@/lib/utils"
import { Term } from "../../Term"
import { COLUMN_ORDER, COLUMNS, ColumnHeader, autoColumns } from "./columns"
import { LIQUIDITY_BG, coreRows, expectedMove, expiryById, expiryOptions, fullChain, shortDate } from "./data"
import { ExpiryGroup } from "./ExpiryGroup"
import type { AddToBuilder, ChainSettings, Sides, StrikeRange } from "./types"
import { useWidth } from "./useWidth"

const RANGES: { value: StrikeRange; label: string }[] = [
  { value: "6", label: "±6" },
  { value: "10", label: "±10" },
  { value: "15", label: "±15" },
  { value: "all", label: "All" },
]

const SIDES: { value: Sides; label: string }[] = [
  { value: "both", label: "Both" },
  { value: "CE", label: "Calls" },
  { value: "PE", label: "Puts" },
]

export function ChainTab({
  u,
  bias,
  expiryIds,
  onExpiryIds,
  settings,
  onSettings,
  onAdd,
  onBuilder,
}: {
  u: Underlying
  bias: MarketRead["bias"]
  expiryIds: string[]
  onExpiryIds: (ids: string[]) => void
  settings: ChainSettings
  onSettings: (patch: Partial<ChainSettings>) => void
  onAdd: AddToBuilder
  onBuilder: () => void
}) {
  const { range, sides, set, custom, collapsed, open } = settings
  const [setBox, width] = useWidth()
  const scroller = useRef<HTMLDivElement>(null)

  // One side alone has twice the room, so it can show more columns.
  const columns = custom ?? autoColumns(set, (width || 720) * (sides === "both" ? 1 : 1.8))
  const expiries = expiryIds.map(expiryById)
  const bandSpan = columns.length

  const totals = useMemo(() => {
    let call = 0
    let put = 0
    for (const id of expiryIds) {
      for (const r of coreRows(u, fullChain(u, expiryById(id)))) {
        call += r.ce.oi
        put += r.pe.oi
      }
    }
    return { call, put }
  }, [u, expiryIds])

  // Keep the index price (or the opened strike) in view when the table is rebuilt.
  const firstId = expiryIds[0]
  useEffect(() => {
    const box = scroller.current
    const target = box?.querySelector<HTMLElement>("[data-open]") ?? box?.querySelector<HTMLElement>("[data-spot]")
    if (!box || !target) return
    const offset = target.getBoundingClientRect().top - box.getBoundingClientRect().top
    box.scrollTop += offset - box.clientHeight * (target.dataset.open ? 0.15 : 0.5) + target.offsetHeight / 2
  }, [range, firstId])

  const nearest = expiries[0]
  const move = expectedMove(u, nearest)
  const pcr = totals.put / totals.call
  const scope = expiries.length === 1 ? shortDate(nearest) : `${expiries.length} expiries`

  return (
    <div className="@container/chain flex min-h-0 flex-1 flex-col">
      <div className="flex shrink-0 flex-wrap items-center gap-1.5 py-1">
        <FilterMulti
          compact
          label="Expirations"
          values={expiryIds}
          onChange={onExpiryIds}
          options={expiryOptions()}
          summary={expiryIds.length === 1 ? shortDate(nearest) : `${expiryIds.length} expiries`}
        />
        <MiniToggle label="Strikes shown" value={range} onChange={(v) => onSettings({ range: v })} options={RANGES} />
        <MiniToggle label="Calls and puts" value={sides} onChange={(v) => onSettings({ sides: v })} options={SIDES} />
        <MiniToggle
          label="Column set"
          value={set}
          onChange={(v) => onSettings({ set: v, custom: null })}
          options={[
            { value: "prices", label: "Prices" },
            { value: "greeks", label: "Greeks" },
          ]}
        />
        <MiniToggle
          label="OI display"
          value={settings.heat ? "heat" : "bars"}
          onChange={(v) => onSettings({ heat: v === "heat" })}
          options={[
            { value: "bars", label: "Bars", title: "OI as bars growing from the strike" },
            { value: "heat", label: "Heatmap", title: "Shade OI and volume cells by size: darker = more" },
          ]}
        />
        <FilterMulti
          compact
          label="Columns"
          values={columns}
          onChange={(v) => onSettings({ custom: COLUMN_ORDER.filter((id) => v.includes(id)) })}
          options={COLUMN_ORDER.map((id) => ({ value: id, label: COLUMNS[id].menu }))}
          summary="Columns"
        />
        {custom && (
          <button type="button" onClick={() => onSettings({ custom: null })} className="text-[11px] text-secondary-text hover:text-foreground">
            Reset
          </button>
        )}
        <span
          className="ml-auto hidden items-center gap-2.5 text-[11px] text-secondary-text @[640px]/chain:flex"
          title="Dots beside the strike show the bid–ask gap: green tight, amber average, red wide. Tinted cells are in the money. Ceiling = strike with the most call OI, Floor = most put OI."
        >
          <span className="inline-flex items-center gap-1">
            {(["good", "fair", "wide"] as const).map((l) => (
              <i key={l} className={cn("size-1.5 rounded-full", LIQUIDITY_BG[l])} />
            ))}
            spread
          </span>
          <span>
            <i className="mr-1 inline-block size-2 rounded-[2px] bg-[var(--chain-itm-strong)] align-middle" />
            <Term k="ITM" />
          </span>
          <span className="ui-mono">1 lot = {u.lotSize}</span>
        </span>
      </div>

      <div ref={setBox} className="flex min-h-0 flex-1 flex-col">
        <div ref={scroller} className="ui-scroll min-h-0 flex-1 overflow-auto border-y border-border">
          <table className="ui-mono w-full border-collapse text-[12px]" aria-label={`${u.symbol} option chain`}>
            <thead className="sticky top-0 z-[2] bg-background shadow-[0_1px_0_var(--border-default)]">
              <tr className="h-6 text-[11px] text-secondary-text">
                {sides !== "PE" && (
                  <th colSpan={bandSpan} className="px-2 text-left font-semibold text-[var(--oi-call)]">
                    Calls
                  </th>
                )}
                <th className="border-x border-border" />
                {sides !== "CE" && (
                  <th colSpan={bandSpan} className="px-2 text-right font-semibold text-[var(--oi-put)]">
                    Puts
                  </th>
                )}
              </tr>
              <tr className="h-6 text-[11px] text-secondary-text">
                {sides !== "PE" &&
                  [...columns].reverse().map((id) => (
                    <th key={`ce-${id}`} className="px-2 text-right font-medium whitespace-nowrap">
                      <ColumnHeader id={id} />
                    </th>
                  ))}
                <th className="border-x border-border px-1 text-center font-medium">
                  <Term k="Strike" />
                </th>
                {sides !== "CE" &&
                  columns.map((id) => (
                    <th key={`pe-${id}`} className="px-2 text-left font-medium whitespace-nowrap">
                      <ColumnHeader id={id} />
                    </th>
                  ))}
              </tr>
            </thead>
            {expiries.map((e) => (
              <ExpiryGroup
                key={e.id}
                u={u}
                expiry={e}
                bias={bias}
                columns={columns}
                sides={sides}
                range={range}
                collapsed={collapsed.includes(e.id)}
                heat={settings.heat}
                open={open}
                width={width}
                onToggle={() => onSettings({ collapsed: collapsed.includes(e.id) ? collapsed.filter((x) => x !== e.id) : [...collapsed, e.id] })}
                onOpen={(next) => onSettings({ open: next })}
                onAdd={onAdd}
                onBuilder={onBuilder}
              />
            ))}
          </table>
        </div>
      </div>

      <dl className="flex h-7 shrink-0 items-center gap-x-4 overflow-hidden text-[11px] whitespace-nowrap text-secondary-text">
        <div className="flex gap-1" title={pcr > 1.1 ? "More puts open: often read as a floor building" : pcr < 0.9 ? "More calls open: often read as a ceiling building" : "Calls and puts are balanced"}>
          <dt>
            <Term k="PCR" /> · {scope}
          </dt>
          <dd className="ui-mono font-semibold text-foreground">{num(pcr)}</dd>
        </div>
        <div className="flex gap-1" title="±12 strikes around the index">
          <dt>Call OI</dt>
          <dd className="ui-mono font-semibold text-[var(--oi-call)]">{oiShort(totals.call)}</dd>
        </div>
        <div className="flex gap-1" title="±12 strikes around the index">
          <dt>Put OI</dt>
          <dd className="ui-mono font-semibold text-[var(--oi-put)]">{oiShort(totals.put)}</dd>
        </div>
        <div className="flex gap-1" title={`${int(u.spot - move)} to ${int(u.spot + move)} by ${shortDate(nearest)}`}>
          <dt>
            <Term k="Expected move" />
          </dt>
          <dd className="ui-mono font-semibold text-foreground">±{int(move)}</dd>
        </div>
      </dl>
    </div>
  )
}
