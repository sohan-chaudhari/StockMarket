import type { ReactNode } from "react"
import { Signal as Dot } from "@/components/tv/layout"
import { Button } from "@/components/ui/button"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { int } from "@/lib/format"
import { useOptions } from "@/options/context"
import type { Levels } from "@/options/shared/levels"
import { ADX_GOOD_FROM } from "@/options/shared/rules"
import { Term } from "@/options/Term"
import { TODAY } from "./candles"
import { type Signal } from "./data"
import { outcomeText } from "./rules"

const N = ({ v }: { v: number }) => <span className="ui-mono">{int(v)}</span>

interface Point {
  title: string
  text: ReactNode
}

/** One line on the market. The reasons, what to watch and what proves it wrong sit behind "Why?". */
export function MarketHeadline({
  signal,
  latest,
  levels,
}: {
  signal: Signal
  latest: boolean
  levels: Levels
}) {
  const { u, read } = useOptions()
  const past = latest ? "" : ` (${signal.day === TODAY ? "earlier today" : signal.when})`
  const gamma =
    levels.flip === null ? null : (
      <>
        {" "}
        <Term k="Dealer hedging">Option dealers' hedging</Term> is often read as{" "}
        {u.spot >= levels.flip ? "slowing sharp moves while price stays above" : "speeding moves up while price is below"}{" "}
        the <Term k="Gamma flip">gamma flip</Term>.
      </>
    )

  let tone: "up" | "down" | "watch"
  let label: string
  let line: ReactNode
  let points: Point[]

  if (!signal.type) {
    tone = "watch"
    label = `No trade${past}`
    line = (
      <>
        {u.symbol} is going sideways, so the model {latest ? "says wait" : "said wait"}.
      </>
    )
    points = [
      {
        title: "Why",
        text: (
          <>
            The trend is weak (strength <span className="ui-mono">{signal.adx}</span>) and large traders are not
            taking a side.
          </>
        ),
      },
      {
        title: "Watch",
        text: (
          <>
            A clean move above <N v={levels.ceiling} /> or below <N v={levels.floor} />.
          </>
        ),
      },
      {
        title: "This view is wrong if",
        text: `Trend strength climbs above ${ADX_GOOD_FROM} with a clear break of either level.`,
      },
    ]
  } else {
    const up = signal.type === "CE"
    const finished = signal.outcome !== "open"
    tone = up ? "up" : "down"
    label = `${up ? "Leaning up" : "Leaning down"}${past}`
    line = finished ? (
      <>
        The model leaned {up ? "up" : "down"} here. Result: {outcomeText(signal).toLowerCase()}.
      </>
    ) : (
      <>
        {u.symbol} leaning {up ? "up" : "down"}: buyers in control {up ? "above" : "below"}{" "}
        <N v={signal.stop!.index} />. First hurdle <N v={signal.targets[0].index} />.
      </>
    )
    points = [
      { title: "Why", text: <>{signal.pillars[2].why}{finished ? null : gamma}</> },
      {
        title: "Watch",
        text: up ? (
          <>
            A push past <N v={signal.targets[0].index} />. The heaviest call selling is at <N v={levels.ceiling} />{" "}
            (put/call ratio <span className="ui-mono">{read.pcr.toFixed(2)}</span>).
          </>
        ) : (
          <>
            A break of <N v={signal.targets[0].index} />. The heaviest put selling is at <N v={levels.floor} />{" "}
            (put/call ratio <span className="ui-mono">{read.pcr.toFixed(2)}</span>).
          </>
        ),
      },
      {
        title: "Call is wrong if",
        text: (
          <>
            {u.symbol} {up ? "falls below" : "rises above"} <N v={signal.stop!.index} />.
          </>
        ),
      },
    ]
  }

  return (
    <div className="flex min-w-0 items-center gap-3 border-b border-border py-2">
      <span className="shrink-0">
        <Dot tone={tone}>{label}</Dot>
      </span>
      <p className="t-body min-w-0 flex-1 truncate">
        {line}
      </p>
      <Popover>
        <PopoverTrigger asChild>
          <Button variant="ghost" size="sm" className="shrink-0" aria-label="Why? Reasons, what to watch and what proves the model wrong">
            Why?
          </Button>
        </PopoverTrigger>
        <PopoverContent align="end" className="w-[340px]">
          <dl className="grid gap-3">
            {points.map((p) => (
              <div key={p.title}>
                <dt className="t-micro">{p.title}</dt>
                <dd className="t-body mt-0.5 text-secondary-text">{p.text}</dd>
              </div>
            ))}
          </dl>
        </PopoverContent>
      </Popover>
    </div>
  )
}
