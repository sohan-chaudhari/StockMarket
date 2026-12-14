import type { ReactNode } from "react"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"

/**
 * Every piece of options jargon on the page is wrapped in <Term>.
 * Hovering (or focusing) shows a one-line plain-English meaning — rulebook §7.10 Tooltip:
 * "Explanations for IV, Delta, Theta ...".
 */
export const GLOSSARY = {
  OI: "Open interest — how many contracts are still open. A big number at a strike means many traders have money riding on it.",
  "OI chg": "Change in open interest since yesterday. Rising = new positions being added at this strike.",
  LTP: "Last traded price — the premium quoted for one unit. Multiply by the lot size for the cost of one lot.",
  IV: "Implied volatility — how big a move the market is pricing in. Higher IV = more expensive options.",
  Delta: "How much the option price moves when the index moves 1 point. 0.50 = it moves half as much.",
  Theta: "How much of the quoted premium the option loses each day just from time passing. Multiply by the lot size for one lot.",
  Strike: "The index level at which the option can be exercised.",
  ITM: "In the money — the option already has value if it expired right now (shaded rows).",
  ATM: "At the money — the strike closest to the current index level.",
  PCR: "Put-call ratio — put OI ÷ call OI. Above 1 means more puts are open; often read as a rough sign of a floor below.",
  "Max pain": "The expiry level where option buyers as a group would lose the most money.",
  "Expected move": "The ± range option prices imply for expiry day, with about a 68% chance.",
  "IV rank": "Where today's IV sits in its 1-year range. 0% = cheapest, 100% = most expensive.",
  "Chance of profit": "The probability the trade ends in profit at expiry, estimated from option prices.",
  Breakeven: "The index level at expiry where you neither make nor lose money.",
  "Dealer hedging": "Firms that sell options buy and sell the index to cancel their own risk. That trading can slow or speed up index moves.",
  "Gamma flip": "The index level where estimated dealer hedging changes character: above it often read as calming moves, below it as speeding them up.",
  Rho: "How much an option price changes when interest rates move by 1%. It matters little for short-dated options.",
  HHI: "Herfindahl–Hirschman index: each strike's share of open interest, squared and added up. Closer to 0 means spread out, closer to 1 means crowded.",
  "Lot size": "Options trade in fixed lots. 1 NIFTY lot = 75 units, so premium × 75 = cost of one lot.",
} as const

export type TermKey = keyof typeof GLOSSARY

export function Term({ k, children }: { k: TermKey; children?: ReactNode }) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span
          tabIndex={0}
          className="cursor-help underline decoration-[var(--border-strong)] decoration-dotted underline-offset-4 outline-none focus-visible:decoration-[var(--brand-primary)]"
        >
          {children ?? k}
        </span>
      </TooltipTrigger>
      <TooltipContent side="top" className="max-w-[260px] text-[12px] leading-snug">
        {GLOSSARY[k]}
      </TooltipContent>
    </Tooltip>
  )
}

/** Rulebook §1.3: numbers inside sentences still use Geist + tabular figures. */
export function MonoNumbers({ text }: { text: string }) {
  const parts = text.split(/([₹+\-±]*\d[\d,]*(?:\.\d+)?%?)/g)
  return (
    <>
      {parts.map((p, i) =>
        i % 2 === 1 ? (
          <span key={i} className="ui-mono">
            {p}
          </span>
        ) : (
          p
        ),
      )}
    </>
  )
}
