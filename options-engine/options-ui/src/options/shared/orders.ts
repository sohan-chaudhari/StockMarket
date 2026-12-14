/** One set of checks for every way a paper order can be placed or changed. */
import type { Position, Side } from "@/data/mock"
import { inr, num } from "@/lib/format"
import { account } from "../pages/paper/derive"
import type { Trade } from "../pages/paper/data"

/** A stop-loss and a target are both required, on the right sides of the price. */
export function levelsError(side: Side, price: number, sl: number, tp: number) {
  const long = side === "BUY"
  const kind = long ? "bought" : "sold"
  if (!(sl > 0) || !(tp > 0)) return "Enter a stop-loss and a target above 0."
  if (long ? sl >= price : sl <= price) return `Stop-loss must be ${long ? "below" : "above"} ${num(price)} for a ${kind} option.`
  if (long ? tp <= price : tp >= price) return `Target must be ${long ? "above" : "below"} ${num(price)} for a ${kind} option.`
  return null
}

/** For a new buy order (or a pending one about to fill). */
export function orderError(o: {
  contract: string
  lots: number
  lotSize: number
  /** Price the order would fill at, or its limit. */
  price: number
  sl: number
  tp: number
  positions: Position[]
  closed: Trade[]
  maxPositions: number
}) {
  if (!Number.isInteger(o.lots) || o.lots < 1 || o.lots > 50) return "Lots must be a whole number from 1 to 50."
  if (!(o.price > 0)) return "Enter a price above 0."
  if (o.positions.some((p) => p.contract === o.contract)) return "You already hold this strike. Close it first."
  if (o.positions.length >= o.maxPositions)
    return `You hold ${o.positions.length} open positions and your limit is ${o.maxPositions}. Close one or raise the limit in Auto-trade settings.`
  const levels = levelsError("BUY", o.price, o.sl, o.tp)
  if (levels) return levels
  const need = o.price * o.lots * o.lotSize
  const available = account(o.positions, o.closed).available
  if (need > available) return `This needs ${inr(need, 0)} but only ${inr(available, 0)} is available.`
  return null
}
