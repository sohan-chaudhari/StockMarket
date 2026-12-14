import { Fragment } from "react"
import { EXPIRIES } from "@/data/mock"
import { cn } from "@/lib/utils"
import { shortExpiry, type BuilderLeg } from "./math"

/** One-line leg summary, e.g. "B 24700CE · S 24900CE". Side letter green/red; calls and puts tinted; full text in title. */
export function LegChips({ legs, baseExpiryId }: { legs: BuilderLeg[]; baseExpiryId: string }) {
  const full = legs
    .map((l) => `${l.side === "BUY" ? "Buy" : "Sell"} ${l.lots} lot ${l.strike} ${l.type === "CE" ? "call" : "put"}`)
    .join(", ")
  return (
    <span title={full} className="ui-mono inline-block max-w-full align-middle text-[11px] leading-snug">
      {legs.map((l, i) => {
        const other = l.expiryId && l.expiryId !== baseExpiryId ? EXPIRIES.find((e) => e.id === l.expiryId) : undefined
        return (
          <Fragment key={l.id}>
            {i > 0 && <span className="text-secondary-text"> · </span>}
            <span className={cn(l.off && "opacity-40")}>
              <span className={l.side === "BUY" ? "text-up" : "text-down"}>{l.side === "BUY" ? "B" : "S"}</span>{" "}
              {l.lots > 1 ? `${l.lots}× ` : ""}
              <span className={l.type === "CE" ? "text-[var(--oi-call)]" : "text-[var(--oi-put)]"}>
                {l.strike}
                {l.type}
              </span>
              {other && <span className="text-secondary-text"> {shortExpiry(other)}</span>}
            </span>
          </Fragment>
        )
      })}
    </span>
  )
}
