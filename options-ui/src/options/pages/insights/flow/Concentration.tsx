import type { ChainRow, OptType } from "@/data/mock"
import { int, num, oiShort } from "@/lib/format"
import { cn } from "@/lib/utils"
import { Card, sideName, sideTone } from "../common"

export function concentration(chain: ChainRow[]) {
  const legs = chain.flatMap((r) => [
    { strike: r.strike, side: "CE" as OptType, oi: r.ce.oi },
    { strike: r.strike, side: "PE" as OptType, oi: r.pe.oi },
  ])
  const total = legs.reduce((s, x) => s + x.oi, 0)
  const top = [...legs].sort((a, b) => b.oi - a.oi).slice(0, 5)
  return {
    top: top.map((x) => ({ ...x, share: (x.oi / total) * 100 })),
    topShare: (top.reduce((s, x) => s + x.oi, 0) / total) * 100,
    hhi: legs.reduce((s, x) => s + (x.oi / total) ** 2, 0),
  }
}

/** The five most crowded contracts. A few holding most OI means those levels matter more. */
export function ConcentrationCard({ chain }: { chain: ChainRow[] }) {
  const c = concentration(chain)
  const crowded = c.topShare > 50
  return (
    <Card
      className="min-h-0"
      title="How crowded is the OI?"
      hint={`Top 5 hold ${num(c.topShare, 0)}% of all OI. ${crowded ? "Crowded: reactions here can be sharp." : "Spread out, no single strike dominates."}`}
      actions={<span className="t-micro shrink-0 font-normal" title="Herfindahl index: 0 spread out, 1 all in one contract">HHI {num(c.hhi, 3)}</span>}
    >
      <ul className="min-h-0 flex-1 overflow-auto">
        {c.top.map((x) => (
          <li key={`${x.strike}${x.side}`} className="grid h-7 grid-cols-[92px_1fr_96px] items-center gap-3 border-b border-border text-[13px]">
            <span className="ui-mono font-semibold">
              {int(x.strike)} <span className={cn("font-normal", sideTone(x.side))}>{sideName(x.side)}</span>
            </span>
            <span aria-hidden className="h-1.5 rounded-full bg-elevated">
              <span className={cn("block h-full rounded-full", x.side === "CE" ? "bg-[var(--oi-call)]" : "bg-[var(--oi-put)]")} style={{ width: `${(x.share / c.top[0].share) * 100}%` }} />
            </span>
            <span className="ui-mono text-right text-secondary-text">
              {oiShort(x.oi)} · {num(x.share, 1)}%
            </span>
          </li>
        ))}
      </ul>
    </Card>
  )
}
