import { Stats, type StatItem } from "@/components/tv/layout"
import { int, num } from "@/lib/format"
import { cn } from "@/lib/utils"
import type { Levels } from "@/options/shared/levels"
import { Term } from "@/options/Term"

/** The index levels in a short strip: floor, price now, ceiling and the gamma flip, with the distance to each. */
export function KeyLevels({
  spot,
  levels,
  expiryLabel,
}: {
  spot: number
  levels: Levels
  expiryLabel: string
}) {
  const { flip } = levels
  const marks = [
    { name: "Floor", price: levels.floor, color: "text-[var(--oi-put)]" },
    ...(flip === null ? [] : [{ name: "Gamma flip", price: flip, color: "text-warn" }]),
    { name: "Now", price: spot, color: "" },
    { name: "Ceiling", price: levels.ceiling, color: "text-[var(--oi-call)]" },
  ].sort((a, b) => a.price - b.price)
  const lo = marks[0].price
  const span = marks[marks.length - 1].price - lo || 1
  // 12% margin each side keeps the end labels inside the box on narrow screens.
  const x = (p: number) => 12 + (76 * (p - lo)) / span

  const away = (p: number) => `${int(Math.abs(p - spot))} points ${p >= spot ? "above" : "below"}`
  const items: StatItem[] = [
    { label: "Floor", value: int(levels.floor), sub: `${away(levels.floor)}. Most puts are open here.` },
    { label: "Ceiling", value: int(levels.ceiling), sub: `${away(levels.ceiling)}. Most calls are open here.` },
    {
      label: <Term k="Gamma flip">Gamma flip</Term>,
      value: flip === null ? "–" : int(flip),
      tone: "watch",
      sub:
        flip === null
          ? "No flip level near the index."
          : `${away(flip)}. ${spot >= flip ? "Above it, moves tend to be calmer." : "Below it, moves tend to be faster."}`,
    },
  ]

  return (
    <div className="flex h-full flex-col justify-between">
      <div className="relative h-[84px] shrink-0" aria-hidden="true">
        <div className="absolute top-1/2 h-px w-full bg-border" />
        <div
          className="absolute top-1/2 h-[3px] -translate-y-1/2 rounded-full bg-[var(--border-strong)]"
          style={{
            left: `${x(levels.floor)}%`,
            width: `${Math.max(0, x(levels.ceiling) - x(levels.floor))}%`,
          }}
        />
        {marks.map((m, i) => (
          <div key={m.name} className="absolute inset-y-0 w-0" style={{ left: `${x(m.price)}%` }}>
            <span className={cn("absolute top-1/2 h-3 w-px -translate-y-1/2 bg-current", m.color)} />
            <span
              className={cn(
                "absolute -translate-x-1/2 text-center whitespace-nowrap",
                i % 2 === 0 ? "bottom-0" : "top-0"
              )}
            >
              <span className={cn("t-micro block", m.color)}>{m.name}</span>
              <span
                className={cn(
                  "ui-mono text-[12px] font-semibold",
                  m.name === "Now" &&
                    "rounded-[var(--radius-pill)] bg-foreground px-2 py-0.5 text-[var(--text-inverse)]"
                )}
              >
                {m.name === "Now" ? num(m.price) : int(m.price)}
              </span>
            </span>
          </div>
        ))}
      </div>
      <Stats items={items} />
      <p className="t-micro font-normal">
        Minor: <Term k="Max pain">max pain</Term> <span className="ui-mono">{int(levels.maxPain)}</span>. A pin
        level only matters in the last two days before the {expiryLabel} expiry.
      </p>
    </div>
  )
}
