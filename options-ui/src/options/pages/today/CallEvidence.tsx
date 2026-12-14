import { useState, type ReactNode } from "react"
import { Signal as Dot } from "@/components/tv/layout"
import { Progress } from "@/components/ui/progress"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { num } from "@/lib/format"
import { useOptions } from "@/options/context"
import { ADX_HELP, TREND_WORDS, autoCheck, trendZone } from "@/options/shared/rules"
import { usePaper } from "../paper/store"
import { type Signal } from "./data"

function Help({ tip, children }: { tip: string; children: ReactNode }) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          className="cursor-help underline decoration-[var(--border-strong)] decoration-dotted underline-offset-4"
        >
          {children}
        </button>
      </TooltipTrigger>
      <TooltipContent className="max-w-[260px] text-[12px] leading-snug">{tip}</TooltipContent>
    </Tooltip>
  )
}

/** The match score as one line: the number, a word for it, and what it means. */
export function Confidence({ score, strong }: { score: number; strong: number }) {
  const word = score >= strong ? "Strong match" : score >= 60 ? "Fair match" : "Weak match"
  const tone = score >= strong ? "ui-text-green" : score >= 60 ? "text-warn" : "text-secondary-text"
  return (
    <p className="t-body flex flex-wrap items-baseline gap-x-2">
      <span>Confidence</span>
      <span className="ui-mono font-semibold">{score}</span>
      <span className="t-micro font-normal">out of 100 ·</span>
      <Dot tone={score >= strong ? "up" : score >= 60 ? "watch" : undefined}>
        <span className={tone}>{word}</span>
      </Dot>
    </p>
  )
}

/** Pillar bars; press one to read it in plain words (works on touch and keyboard). */
function Reasons({ signal }: { signal: Signal }) {
  const [open, setOpen] = useState("")
  return (
    <>
      <ul className="mt-2">
        {signal.pillars.map((p) => (
          <li key={p.label}>
            <button
              type="button"
              aria-expanded={open === p.label}
              onClick={() => setOpen(open === p.label ? "" : p.label)}
              className="flex h-7 w-full items-center gap-3 text-left hover:bg-[var(--row-hover)]"
            >
              <span className="t-micro w-[112px] shrink-0">{p.label}</span>
              <Progress value={(p.score / p.max) * 100} aria-label={`${p.label} ${p.score} of ${p.max}`} className="min-w-0 flex-1" />
              <span className="ui-mono w-11 shrink-0 text-right text-[12px]">
                {p.score}/{p.max}
              </span>
            </button>
            {open === p.label && <p className="t-micro pt-1 pb-2 font-normal">{p.why}</p>}
          </li>
        ))}
      </ul>
      <p className="t-micro mt-2 font-normal">Select a reason to read it in plain words.</p>
    </>
  )
}

/** The evidence behind the call: sub-scores, market condition and the auto-trade verdict. Shown under "Show details". */
export function CallEvidence({ signal }: { signal: Signal }) {
  const { u, read, go } = useOptions()
  const { config } = usePaper()
  const auto = autoCheck(config, {
    symbol: u.symbol,
    wait: signal.call === "WAIT",
    score: signal.score,
    adx: signal.adx,
    minute: 9 * 60 + 15 + signal.bar * 5,
    // Tuesday expiry: from the call's own time (IST), so engine calls work too.
    expiryDay: new Date(signal.ts + 5.5 * 3600_000).getUTCDay() === 2,
  })
  const trend = TREND_WORDS[trendZone(signal.adx)]

  return (
    <div className="flex flex-col">
      <div className="border-b border-border py-3">
        <p className="t-micro">Sub-scores</p>
        <Reasons signal={signal} />
      </div>

      <dl className="grid grid-cols-2 gap-3 border-b border-border py-3">
        <div>
          <dt className="t-micro">
            <Help tip={ADX_HELP}>Trend strength</Help>
          </dt>
          <dd className="ui-mono mt-1 text-[15px] font-semibold">{signal.adx}</dd>
          <dd className="t-micro mt-1 font-normal">{trend}</dd>
        </div>
        <div>
          <dt className="t-micro">
            <Help tip="India VIX is the market's fear gauge. Higher means bigger swings are expected and options cost more.">
              India VIX
            </Help>
          </dt>
          <dd className="ui-mono mt-1 text-[15px] font-semibold">{num(read.vix)}</dd>
          <dd className="t-micro mt-1 font-normal">{read.vix < 15 ? "Calm" : read.vix < 20 ? "Nervous" : "Fearful"}</dd>
        </div>
      </dl>

      <div className="py-3">
        <Dot tone={auto.take ? "up" : "watch"}>{auto.take ? "Auto-trade: eligible" : "Auto-trade: skipped"}</Dot>
        <p className="t-micro mt-1 font-normal">
          {auto.text}{" "}
          <button
            type="button"
            className="text-[var(--brand-highlight)] hover:underline"
            onClick={() => go("paper", "auto")}
          >
            Open Auto-trade
          </button>
        </p>
      </div>
    </div>
  )
}
