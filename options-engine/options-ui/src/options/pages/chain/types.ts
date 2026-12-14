import type { OptType, Side } from "@/data/mock"

export interface AddRequest {
  expiryId: string
  side: Side
  type: OptType
  strike: number
  price: number
}

export type AddToBuilder = (req: AddRequest) => void
export type ShowInChain = (expiryId: string, strike: number, type: OptType) => void

export type StrikeRange = "6" | "10" | "15" | "all"
export type Sides = "both" | "CE" | "PE"
export type ColumnSet = "prices" | "greeks"
export type ColId = "bidask" | "delta" | "gamma" | "theta" | "vega" | "iv" | "oichg" | "oi" | "volume" | "chg" | "ltp"

export interface OpenStrike {
  expiryId: string
  strike: number
  type: OptType
}

export interface ChainSettings {
  range: StrikeRange
  sides: Sides
  set: ColumnSet
  /** Columns the user ticked by hand; null = pick automatically from the available width. */
  custom: ColId[] | null
  /** Shade OI and volume cells by size (heatmap) instead of drawing bars. */
  heat?: boolean
  collapsed: string[]
  open: OpenStrike | null
}
