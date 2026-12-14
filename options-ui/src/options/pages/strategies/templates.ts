/**
 * Ready-made strategies: every template of the current LEVERAGE builder, plus calendar /
 * diagonal spreads (possible here because legs can sit on different expiries).
 * Legs are written as "<B|S> <CE|PE> <strike steps from ATM> [lots] [n = next expiry]".
 */
import type { OptType, Side } from "@/data/mock"

export type ViewKey = "Bullish" | "Bearish" | "Rangebound" | "Big move"
export const VIEW_KEYS: ViewKey[] = ["Bullish", "Bearish", "Rangebound", "Big move"]

export interface TemplateLeg {
  side: Side
  type: OptType
  offset: number
  lots: number
  /** Sits on the expiry after the selected one (calendar spreads). */
  next: boolean
}

export interface Template {
  id: string
  name: string
  view: ViewKey
  description: string
  legs: TemplateLeg[]
}

function t(view: ViewKey, name: string, description: string, ...legs: string[]): Template {
  return {
    id: name.toLowerCase().replace(/[^a-z0-9]+/g, "-"),
    name,
    view,
    description,
    legs: legs.map((s) => {
      const [side, type, offset, lots = "1", next] = s.split(" ")
      return { side: side === "B" ? "BUY" : "SELL", type: type as OptType, offset: Number(offset), lots: Number(lots), next: next === "n" }
    }),
  }
}

export const TEMPLATES: Template[] = [
  t("Bullish", "Long Call", "Buy a call. Big upside, loss capped at what you pay.", "B CE 0"),
  t("Bullish", "Bull Call Spread", "Cheaper bullish bet. Profit and loss both capped.", "B CE 0", "S CE 4"),
  t("Bullish", "Bull Put Spread", "Collect premium while the index holds up. Loss capped.", "S PE 0", "B PE -4"),
  t("Bullish", "Call Ratio Spread", "Buy 1, sell 2 higher calls. Loses on a very sharp rally.", "B CE 0", "S CE 4 2"),
  t("Bullish", "Synthetic Long Future", "Behaves like holding the index future.", "B CE 0", "S PE 0"),
  t("Bullish", "Naked Short Put", "Collect premium; large loss if the index falls hard.", "S PE 0"),
  t("Bullish", "Call Ratio Back Spread", "Sell 1, buy 2 higher calls. Gains on a strong rally.", "S CE 2", "B CE 5 2"),
  t("Bullish", "Bull Condor", "Profits if the index rises into a higher band.", "B CE 0", "S CE 3", "S CE 5", "B CE 8"),
  t("Bullish", "Bull Butterfly", "Low-cost bet that the index rises to a set level.", "B CE 2", "S CE 5 2", "B CE 8"),
  t("Bullish", "Range Forward", "Near-free bullish bet: buy a call, sell a put.", "B CE 3", "S PE -3"),

  t("Bearish", "Long Put", "Buy a put. Gains as the index falls, loss capped.", "B PE 0"),
  t("Bearish", "Bear Put Spread", "Cheaper bearish bet. Profit and loss both capped.", "B PE 0", "S PE -4"),
  t("Bearish", "Bear Call Spread", "Collect premium while the index stays down. Loss capped.", "S CE 0", "B CE 4"),
  t("Bearish", "Put Ratio Spread", "Buy 1, sell 2 lower puts. Loses on a crash.", "B PE 0", "S PE -4 2"),
  t("Bearish", "Synthetic Short Future", "Behaves like shorting the index future.", "S CE 0", "B PE 0"),
  t("Bearish", "Naked Short Call", "Collect premium; unlimited loss if the index rallies.", "S CE 0"),
  t("Bearish", "Put Ratio Back Spread", "Sell 1, buy 2 lower puts. Gains on a sharp fall.", "S PE -2", "B PE -5 2"),
  t("Bearish", "Bear Condor", "Profits if the index falls into a lower band.", "B PE 0", "S PE -3", "S PE -5", "B PE -8"),
  t("Bearish", "Bear Butterfly", "Low-cost bet that the index falls to a set level.", "B PE -2", "S PE -5 2", "B PE -8"),
  t("Bearish", "Bear Range Forward", "Near-free bearish bet: sell a call, buy a put.", "S CE 3", "B PE -3"),

  t("Rangebound", "Iron Condor", "Earn premium inside a range. Loss capped by the outer legs.", "S PE -3", "B PE -6", "S CE 3", "B CE 6"),
  t("Rangebound", "Iron Butterfly", "More premium, narrower range. Best if the index barely moves.", "S CE 0", "S PE 0", "B CE 4", "B PE -4"),
  t("Rangebound", "Short Straddle", "Sell call and put at today's level. Unlimited risk.", "S CE 0", "S PE 0"),
  t("Rangebound", "Short Strangle", "Wider profit zone than a straddle. Unlimited risk.", "S CE 3", "S PE -3"),
  t("Rangebound", "Jade Lizard", "Sell a put plus a call spread. Little or no upside risk.", "S PE -3", "S CE 3", "B CE 6"),
  t("Rangebound", "Long Call Butterfly", "Low cost; pays most if the index ends near today.", "B CE -4", "S CE 0 2", "B CE 4"),
  t("Rangebound", "Long Put Butterfly", "Same shape as the call butterfly, built with puts.", "B PE 4", "S PE 0 2", "B PE -4"),
  t("Rangebound", "Long Call Condor", "Wider butterfly: profits across a broader band.", "B CE -4", "S CE -1", "S CE 1", "B CE 4"),
  t("Rangebound", "Long Put Condor", "Put version of the call condor.", "B PE 4", "S PE 1", "S PE -1", "B PE -4"),
  t("Rangebound", "Covered Call", "Sell a higher call against index units you already hold.", "S CE 2"),
  t("Rangebound", "Protective Put", "Insurance for index units you already hold.", "B PE -2"),
  t("Rangebound", "Box Spread", "Locks a fixed value wherever the index closes.", "B CE 0", "S PE 0", "S CE 4", "B PE 4"),
  t("Rangebound", "Call Calendar", "Sell this expiry, buy the next. Gains from time decay.", "S CE 0", "B CE 0 1 n"),
  t("Rangebound", "Put Calendar", "Calendar spread built with puts.", "S PE 0", "B PE 0 1 n"),
  t("Rangebound", "Diagonal Call Spread", "Calendar with a higher strike sold on the near expiry.", "S CE 3", "B CE 0 1 n"),

  t("Big move", "Long Straddle", "Gains from a big move either way. Loses if flat.", "B CE 0", "B PE 0"),
  t("Big move", "Long Strangle", "Cheaper than a straddle; needs a bigger move.", "B CE 3", "B PE -3"),
  t("Big move", "Reverse Iron Condor", "Pay a little to gain from a break out of the range.", "B PE -3", "S PE -6", "B CE 3", "S CE 6"),
  t("Big move", "Short Call Condor", "Receive premium; gains if the index leaves the band.", "S CE -4", "B CE -1", "B CE 1", "S CE 4"),
  t("Big move", "Short Put Butterfly", "Receive premium; gains on a move away from today.", "S PE 4", "B PE 0 2", "S PE -4"),
]
