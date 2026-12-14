import type { ChainRow, OptType } from "@/data/mock"
import { classify, type Build } from "../common"
import type { Session } from "../data/session"

export interface StrikeChange {
  strike: number
  side: OptType
  oi: number
  oiChg: number
  price: number
  priceChg: number
  pricePct: number
  build: Build
}

/** OI and premium change per contract: since yesterday's close (start 0) or since a point today. */
export function strikeChanges(chain: ChainRow[], session: Session, start: number): StrikeChange[] {
  return chain.flatMap((r, i) =>
    (["CE", "PE"] as const).map((side) => {
      const leg = side === "CE" ? r.ce : r.pe
      const path = side === "CE" ? session.strikes[i].ce : session.strikes[i].pe
      const oiChg = start === 0 ? leg.oiChg : leg.oi - path.oi[start]
      const priceChg = start === 0 ? leg.chg : leg.ltp - path.ltp[start]
      const pricePct = start === 0 ? leg.chgPct : (priceChg / path.ltp[start]) * 100
      return { strike: r.strike, side, oi: leg.oi, oiChg, price: leg.ltp, priceChg, pricePct, build: classify(oiChg, priceChg) }
    }),
  )
}
