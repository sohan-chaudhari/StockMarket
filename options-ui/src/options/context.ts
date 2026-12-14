import { createContext, useContext, type Dispatch, type SetStateAction } from "react"
import type { ChainRow, Expiry, MarketRead, OptType, Position, Side, StrategyLeg, Underlying } from "@/data/mock"

export type PageId = "today" | "chain" | "insights" | "strategies" | "paper"
export type SheetId = "chain" | "calendar" | null

export interface OptionsContextValue {
  /** Selected index (spot, lot size, strike step). */
  u: Underlying
  setSymbol: (symbol: string) => void
  expiry: Expiry
  setExpiryId: (id: string) => void
  /** Option chain of `u` for `expiry` (±12 strikes). */
  chain: ChainRow[]
  read: MarketRead
  /** Strategy-builder legs, shared so the chain can add to them. */
  legs: StrategyLeg[]
  setLegs: Dispatch<SetStateAction<StrategyLeg[]>>
  /** Adds a 1-lot leg to the builder (does not navigate). */
  addLeg: (leg: { side: Side; type: OptType; strike: number; price: number }) => void
  positions: Position[]
  setPositions: Dispatch<SetStateAction<Position[]>>
  page: PageId
  /** Sub-tab of the current page, "" for the page's default. */
  tab: string
  go: (page: PageId, tab?: string) => void
  sheet: SheetId
  setSheet: (s: SheetId) => void
  /** Tab open inside the options panel: chain, build, find, decay, screener. */
  sheetTab: string
  setSheetTab: (t: string) => void
}

export const OptionsContext = createContext<OptionsContextValue | null>(null)

export function useOptions() {
  const v = useContext(OptionsContext)
  if (!v) throw new Error("useOptions must be used inside <OptionsProvider>")
  return v
}
