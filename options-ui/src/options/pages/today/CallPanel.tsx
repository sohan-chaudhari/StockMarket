import { isLiveFeed } from "@/data/live"
import { contractSymbol, placeOptionOrder, portfolioSignedIn } from "@/data/portfolio"
import { useState } from "react"
import { toast } from "sonner"
import { ChevronDown } from "lucide-react"
import { EXPIRIES } from "@/data/mock"
import { FilterSelect } from "@/components/tv/controls"
import { Button } from "@/components/ui/button"
import { inr, num, pct, signedInr, toneClass } from "@/lib/format"
import { cn } from "@/lib/utils"
import { useOptions } from "@/options/context"
import { orderError } from "@/options/shared/orders"
import { ADX_GOOD_FROM } from "@/options/shared/rules"
import { Term } from "@/options/Term"
import { newLegId, quote, type BuilderLeg } from "../strategies/math"
import { usePaper } from "../paper/store"
import { CallEvidence, Confidence } from "./CallEvidence"
import { type Signal } from "./data"
import { outcomeText } from "./rules"

/** What to do: the model's call with its price plan, or "no trade", for the selected signal. */
export function CallPanel({
  signals,
  signal,
  onSelect,
  sample = false,
}: {
  signals: Signal[]
  signal: Signal
  onSelect: (id: string) => void
  /** true while these are example calls (the engine is not reachable) */
  sample?: boolean
}) {
  const { config } = usePaper()
  const [latest, previous] = signals
  const [details, setDetails] = useState(false)
  const view = signal.id === latest.id ? "latest" : signal.id === previous?.id ? "previous" : "other"

  return (
    <section aria-label="Model call" className="flex min-w-0 flex-col">
      <div className="flex items-center justify-between gap-2 pb-1">
        <h2 className="t-h3">
          Model call
          {sample && (
            <span className="t-micro ml-2 rounded-[3px] border border-amber-500/40 px-1 py-px font-normal text-amber-500" title="The model is not connected to live data yet: this call, its prices and the past calls are examples.">
              sample
            </span>
          )}
        </h2>
        <FilterSelect
          label="Which call to show"
          value={view}
          onChange={(v) => {
            if (v !== "other") onSelect(v === "previous" && previous ? previous.id : latest.id)
          }}
          options={[
            { value: "latest", label: "Latest call" },
            { value: "previous", label: "Previous call" },
            ...(view === "other" ? [{ value: "other" as const, label: `Call from ${signal.when}` }] : []),
          ]}
        />
      </div>

      <div aria-live="polite">
        {view !== "latest" && <p className="t-micro pb-1 text-warn">Showing an earlier call from {signal.when}.</p>}
        {signal.type ? <Trade signal={signal} /> : <Wait signal={signal} onBack={() => onSelect(latest.id)} showBack={view !== "latest"} />}
      </div>

      <Confidence score={signal.score} strong={config.min_signal_score} />

      <div className="pt-2">
        <Button
          variant="ghost"
          size="sm"
          aria-expanded={details}
          aria-controls="call-details"
          onClick={() => setDetails((d) => !d)}
          className="-ml-2.5"
        >
          {details ? "Hide details" : "Show details"}
          <ChevronDown className={cn("transition-transform", details && "rotate-180")} />
        </Button>
      </div>

      {details && (
        <div id="call-details" className="flex flex-col">
          {signal.type ? <TradeDetails signal={signal} /> : <WaitDetails signal={signal} />}
          <CallEvidence signal={signal} />
        </div>
      )}
    </section>
  )
}

function Wait({ signal, onBack, showBack }: { signal: Signal; onBack: () => void; showBack: boolean }) {
  const { u } = useOptions()
  return (
    <div className="border-b border-border py-3">
      <p className="t-h1 text-warn">No trade right now</p>
      <p className="t-body mt-1 text-secondary-text">
        {u.symbol} is moving sideways (trend strength <span className="ui-mono">{signal.adx}</span>). Buying options in a
        flat market usually loses money to time decay.
      </p>
      {showBack && (
        <Button variant="outline" size="sm" className="mt-3" onClick={onBack}>
          See the latest call
        </Button>
      )}
    </div>
  )
}

function WaitDetails({ signal }: { signal: Signal }) {
  const { config } = usePaper()
  return (
    <div className="border-b border-border py-3">
      <p className="t-micro">The model will make a call when</p>
      <ul className="t-body mt-1 list-disc space-y-1 pl-5 text-[13px] text-secondary-text">
        <li>
          trend strength rises above <span className="ui-mono">{ADX_GOOD_FROM}</span>
        </li>
        <li>
          match score reaches <span className="ui-mono">{config.min_signal_score}</span> or more (now{" "}
          <span className="ui-mono">{signal.score}</span>)
        </li>
        <li>large traders clearly pick a side</li>
      </ul>
    </div>
  )
}

function Trade({ signal }: { signal: Signal }) {
  const { u, expiry, legs, setLegs, positions, setPositions, go } = useOptions()
  const { config, closed } = usePaper()
  const type = signal.type!
  const isCall = type === "CE"
  const stop = signal.stop!
  const target = signal.targets[0]
  const open = signal.outcome === "open"
  const contract = `${u.symbol} ${signal.expiryLabel} ${signal.strike} ${type}`
  const posId = `today-${signal.id}`
  // Priced and added on the call's own expiry, whatever the page's expiry is.
  const signalExpiry = EXPIRIES.find((e) => e.label.endsWith(` ${signal.expiryLabel}`))
  const live = isLiveFeed()
  const liveSymbol = contractSymbol(u.symbol, (signalExpiry ?? expiry).id, signal.strike, type)
  const added = live ? positions.some((p) => (p as { symbol?: string }).symbol === liveSymbol) : positions.some((p) => p.id === posId)
  const inBuilder = (legs as BuilderLeg[]).some(
    (l) => l.side === "BUY" && l.type === type && l.strike === signal.strike && (l.expiryId ?? expiry.id) === signalExpiry?.id
  )
  const order = { contract, lots: 1, lotSize: u.lotSize, price: signal.now, sl: stop.premium, tp: target.premium }
  const blocked = live
    ? portfolioSignedIn() !== true
      ? "Sign in to paper trade. Trades go into your LEVERAGE portfolio."
      : null
    : u.symbol !== "NIFTY"
      ? "Paper trading runs on NIFTY only for now."
      : orderError({ ...order, positions, closed, maxPositions: config.max_concurrent_orders })

  const paperTrade = () => {
    if (blocked) return
    if (live) {
      // 1 lot into our portfolio, filled by the backend at its own live price.
      placeOptionOrder({ underlying: u.symbol, expiryIso: (signalExpiry ?? expiry).id, strike: signal.strike, type, side: "BUY", lots: 1, lotSize: u.lotSize, sl: order.sl, tp: order.tp, previewPrice: signal.now })
        .then(() =>
          toast.success("Paper trade placed", { id: posId, description: `1 lot ${contract} · in your portfolio`, action: { label: "View", onClick: () => go("paper") } }),
        )
        .catch((e: Error) => toast.error("Not placed", { id: posId, description: e.message }))
      return
    }
    setPositions((prev) =>
      prev.some((p) => p.id === posId)
        ? prev
        : [
            ...prev,
            {
              id: posId,
              contract,
              side: "BUY",
              lots: 1,
              lotSize: u.lotSize,
              entry: signal.now,
              ltp: signal.now,
              sl: order.sl,
              tp: order.tp,
            },
          ]
    )
    toast.success("Paper trade added", {
      id: posId,
      description: `1 lot ${contract} at ${inr(signal.now)}. No real money.`,
      action: { label: "View", onClick: () => go("paper") },
    })
  }

  const toBuilder = () => {
    if (!signalExpiry || inBuilder) return
    const price = quote(u, signalExpiry, signal.strike, type)
    setLegs((prev) => [
      ...prev,
      { id: newLegId(), side: "BUY", type, strike: signal.strike, lots: 1, price, expiryId: signalExpiry.id } as BuilderLeg,
    ])
    toast.success("Added to strategy builder", {
      id: `leg-${posId}`,
      description: `Buy ${signal.strike} ${type}, ${signalExpiry.label} expiry, at ${inr(price)}.`,
      action: { label: "Open", onClick: () => go("strategies") },
    })
  }

  return (
    <div className="border-b border-border py-3">
      <p className={cn("t-h1", isCall ? "ui-text-green" : "ui-text-red")}>{signal.call}</p>
      <p className="t-label mt-1">
        <span className="ui-mono">
          {u.symbol} {signal.strike} {type}
        </span>{" "}
        <span className="text-secondary-text">
          · <Term k="Strike">strike</Term> expiring {signal.expiryLabel}
        </span>
      </p>
      <p className="mt-2 flex flex-wrap items-baseline gap-x-2">
        <span className="ui-mono text-[22px] font-semibold">{inr(signal.now)}</span>
        {signal.pnlPct !== null && (
          <span className={cn("ui-mono text-[13px]", toneClass(signal.pnlPct))}>{pct(signal.pnlPct, 1)}</span>
        )}
        <span className="t-micro font-normal">{open ? "premium now" : "exit premium"}</span>
      </p>

      <dl className="mt-3 grid grid-cols-3 gap-3 border-t border-border pt-3">
        <PlanCell label="Entry" premium={signal.entry} sub={`${u.symbol} at ${num(signal.spotAt, 0)}`} />
        <PlanCell label="Stop-loss" premium={stop.premium} sub={`${u.symbol} at ${num(stop.index, 0)}`} tone="down" />
        <PlanCell
          label="Target 1"
          premium={target.premium}
          sub={signal.targetsHit > 0 ? "Reached" : `${u.symbol} at ${num(target.index, 0)}`}
          tone="up"
        />
      </dl>

      {open ? (
        <div className="mt-3 flex flex-wrap gap-2">
          <Button variant="buy" onClick={paperTrade} disabled={added || !!blocked}>
            {added ? "Added to paper trades" : "Paper trade this"}
          </Button>
          <Button variant="outline" onClick={toBuilder} disabled={!signalExpiry || inBuilder}>
            {inBuilder ? "In builder" : "Add to builder"}
          </Button>
          {!added && blocked && <p className="t-micro w-full font-normal">{blocked}</p>}
        </div>
      ) : (
        <p className="t-label mt-3">
          {outcomeText(signal)} <span className="text-secondary-text">· this call is finished</span>
        </p>
      )}
    </div>
  )
}

/** Targets 2 and 3, the stop's reason and what one lot costs. Shown under "Show details". */
function TradeDetails({ signal }: { signal: Signal }) {
  const { u } = useOptions()
  const stop = signal.stop!
  return (
    <div className="border-b border-border py-3">
      <table className="w-full border-collapse text-[13px]" aria-label="Stop and further targets for this call">
        <thead>
          <tr className="t-micro h-7 border-b border-border">
            <th className="text-left font-medium">Level</th>
            <th className="text-right font-medium">Premium</th>
            <th className="text-right font-medium">{u.symbol} at</th>
          </tr>
        </thead>
        <tbody>
          <PlanRow label="Stop-loss" note={stop.why} premium={stop.premium} index={stop.index} tone="down" />
          {signal.targets.slice(1).map((t, i) => (
            <PlanRow
              key={i}
              label={`Target ${i + 2}`}
              note={i + 1 < signal.targetsHit ? "Reached" : t.why}
              premium={t.premium}
              index={t.index}
              tone="up"
            />
          ))}
        </tbody>
      </table>
      <p className="t-micro mt-3 font-normal">
        1 <Term k="Lot size">lot</Term> costs{" "}
        <span className="ui-mono text-foreground">{inr(signal.entry * u.lotSize, 0)}</span>. Stop-loss{" "}
        <span className="ui-mono ui-text-red">{signedInr((stop.premium - signal.entry) * u.lotSize, 0)}</span>, target 1{" "}
        <span className="ui-mono ui-text-green">{signedInr((signal.targets[0].premium - signal.entry) * u.lotSize, 0)}</span>.
      </p>
    </div>
  )
}

function PlanCell({
  label,
  premium,
  sub,
  tone,
}: {
  label: string
  premium: number
  sub: string
  tone?: "up" | "down"
}) {
  return (
    <div className="min-w-0">
      <dt className="t-micro">{label}</dt>
      <dd
        className={cn(
          "ui-mono mt-0.5 text-[16px] font-semibold",
          tone === "up" && "ui-text-green",
          tone === "down" && "ui-text-red"
        )}
      >
        {inr(premium)}
      </dd>
      <dd className="t-micro font-normal">{sub}</dd>
    </div>
  )
}

function PlanRow({
  label,
  note,
  premium,
  index,
  tone,
}: {
  label: string
  note: string
  premium: number
  index: number
  tone?: "up" | "down"
}) {
  return (
    <tr className="border-b border-border">
      <th scope="row" className="py-1.5 pr-2 text-left font-normal">
        <span className="t-label">{label}</span>
        <span className="t-micro block font-normal">{note}</span>
      </th>
      <td className={cn("ui-mono text-right font-semibold", tone === "up" && "ui-text-green", tone === "down" && "ui-text-red")}>
        {inr(premium)}
      </td>
      <td className="ui-mono pl-2 text-right text-secondary-text">{num(index, 0)}</td>
    </tr>
  )
}
