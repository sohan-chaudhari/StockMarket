/** The fixed list of synthetic calls (newest first) and the plain-word reasons behind them. */
import type { Call, Pillar } from "./data"

export type Spec = [
  day: number,
  bar: number,
  call: Call,
  score: number,
  adx: number,
]

export const SPECS: Spec[] = [
  [9, 60, "BUY CALL", 82, 36],
  [9, 39, "WAIT", 54, 24],
  [9, 18, "BUY CALL", 78, 33],
  [8, 54, "WAIT", 47, 21],
  [8, 30, "BUY CALL", 76, 31],
  [7, 45, "BUY PUT", 66, 28],
  [7, 20, "BUY CALL", 80, 35],
  [6, 40, "WAIT", 51, 22],
  [6, 16, "BUY PUT", 84, 38],
  [5, 50, "BUY CALL", 71, 29],
  [5, 22, "BUY PUT", 77, 34],
  [4, 48, "BUY CALL", 63, 41],
  [4, 6, "BUY PUT", 88, 37],
  [3, 52, "WAIT", 58, 26],
  [3, 24, "BUY CALL", 79, 32],
  [2, 46, "BUY PUT", 68, 30],
  [2, 20, "BUY CALL", 85, 39],
  [1, 55, "WAIT", 44, 19],
  [1, 28, "BUY CALL", 81, 35],
  [0, 30, "BUY PUT", 70, 31],
]

const WHY: Record<Call, [string, number, string][]> = {
  "BUY CALL": [
    [
      "Open interest",
      30,
      "Put sellers are adding faster than call sellers, often read as the floor getting stronger.",
    ],
    [
      "Trend",
      35,
      "Price is making higher highs and higher lows on the 15-minute chart.",
    ],
    [
      "Big money flow",
      38,
      "Large traders are buying calls and covering short puts.",
    ],
    [
      "Option prices",
      30,
      "Options are not expensive, so buying them is reasonable.",
    ],
    ["Chart structure", 10, "A buy zone sits just below the price."],
    ["Futures flow", 10, "Futures are being bought along with the index."],
  ],
  "BUY PUT": [
    [
      "Open interest",
      30,
      "Call sellers are adding faster than put sellers, often read as the ceiling pressing down.",
    ],
    [
      "Trend",
      35,
      "Price is making lower highs and lower lows on the 15-minute chart.",
    ],
    ["Big money flow", 38, "Large traders are buying puts and selling calls."],
    [
      "Option prices",
      30,
      "Options are not expensive, so buying them is reasonable.",
    ],
    ["Chart structure", 10, "A sell zone sits just above the price."],
    ["Futures flow", 10, "Futures are being sold along with the index."],
  ],
  WAIT: [
    ["Open interest", 30, "Calls and puts are being added about equally."],
    ["Trend", 35, "Price is moving sideways with no clear direction."],
    ["Big money flow", 38, "Large traders are not taking a side."],
    [
      "Option prices",
      30,
      "Options lose value each day while price stays flat.",
    ],
    ["Chart structure", 10, "No zone is close enough to lean on."],
    ["Futures flow", 10, "Futures activity is mixed."],
  ],
}

const OFFSET = [0.04, 0.02, -0.07, 0.05, -0.02, -0.1]

export function pillars(call: Call, score: number): Pillar[] {
  return WHY[call].map(([label, max, why], i) => {
    const weak = call === "WAIT" && (i === 1 || i === 2) ? 0.25 : 0
    const frac = Math.min(
      1,
      Math.max(0.1, score / 100 + OFFSET[(i + score) % OFFSET.length] - weak)
    )
    return { label, max, why, score: Math.round(max * frac) }
  })
}
