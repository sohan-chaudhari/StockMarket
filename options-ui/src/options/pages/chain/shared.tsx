import { Rows3 } from "lucide-react"
import { Button } from "@/components/ui/button"
import type { OptType, Side } from "@/data/mock"
import { int } from "@/lib/format"
import { cn } from "@/lib/utils"

export function StrikeName({ strike, type }: { strike: number; type: OptType }) {
  return (
    <span className="ui-mono font-semibold whitespace-nowrap">
      {int(strike)} <span className={cn("text-[11px]", type === "CE" ? "text-[var(--brand-highlight)]" : "text-down")}>{type}</span>
    </span>
  )
}

/** Buy / sell into the builder, and jump to the strike in the chain. */
export function RowActions({
  strike,
  type,
  sides = ["BUY", "SELL"],
  onSide,
  onShow,
}: {
  strike: number
  type: OptType
  sides?: Side[]
  onSide: (side: Side) => void
  onShow: () => void
}) {
  return (
    <span className="inline-flex items-center justify-end gap-1" onClick={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()}>
      {sides.map((side) => (
        <Button
          key={side}
          size="xs"
          variant={side === "BUY" ? "buy" : "sell"}
          aria-label={`${side === "BUY" ? "Buy" : "Sell"} ${int(strike)} ${type}: add to builder`}
          onClick={() => onSide(side)}
        >
          {side === "BUY" ? "Buy" : "Sell"}
        </Button>
      ))}
      <Button size="icon-xs" variant="ghost" aria-label={`Show ${int(strike)} ${type} in the chain`} title="Show in chain" onClick={onShow}>
        <Rows3 />
      </Button>
    </span>
  )
}
