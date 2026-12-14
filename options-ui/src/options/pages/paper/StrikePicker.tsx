import { useEffect, useRef } from "react"
import type { ChainRow, OptType } from "@/data/mock"
import { int, num } from "@/lib/format"
import { cn } from "@/lib/utils"

/** Scrollable strike list: tap a call or put price to put it on the order ticket. */
export function StrikePicker({
  chain,
  spot,
  strike,
  type,
  onPick,
}: {
  chain: ChainRow[]
  spot: number
  strike: number | null
  type: OptType
  onPick: (strike: number, type: OptType) => void
}) {
  const box = useRef<HTMLDivElement>(null)
  const atm = chain.reduce((a, r) => (Math.abs(r.strike - spot) < Math.abs(a.strike - spot) ? r : a)).strike

  useEffect(() => {
    const el = box.current
    const row = el?.querySelector<HTMLElement>("[data-atm]")
    if (el && row) el.scrollTop = row.offsetTop - el.clientHeight / 2 + row.clientHeight / 2
  }, [atm])

  const cell = (k: number, t: OptType, ltp: number) => (
    <button
      type="button"
      aria-pressed={strike === k && type === t}
      aria-label={`${k} ${t === "CE" ? "call" : "put"} at ₹${num(ltp)}`}
      onClick={() => onPick(k, t)}
      className="ui-mono h-8 rounded-[var(--radius-sm)] text-[13px] hover:bg-[var(--bg-elevated)] aria-pressed:bg-brand-soft aria-pressed:font-semibold aria-pressed:ring-1 aria-pressed:ring-[var(--brand-highlight)]"
    >
      {num(ltp)}
    </button>
  )

  return (
    <div>
      <div className="t-micro grid grid-cols-[1fr_96px_96px] gap-1 border-b border-border pb-1.5 text-center">
        <span>Strike</span>
        <span>Call price</span>
        <span>Put price</span>
      </div>
      <div ref={box} className="ui-scroll relative max-h-[220px] overflow-y-auto">
        {chain.map((r) => (
          <div
            key={r.strike}
            data-atm={r.strike === atm || undefined}
            className={cn("grid grid-cols-[1fr_96px_96px] items-center gap-1 border-b border-border", r.strike === atm && "bg-[var(--bg-elevated)]")}
          >
            <span className="ui-mono text-center text-[13px]">
              {int(r.strike)}
              {r.strike === atm && <span className="t-micro ml-1.5 text-warn">ATM</span>}
            </span>
            {cell(r.strike, "CE", r.ce.ltp)}
            {cell(r.strike, "PE", r.pe.ltp)}
          </div>
        ))}
      </div>
    </div>
  )
}
