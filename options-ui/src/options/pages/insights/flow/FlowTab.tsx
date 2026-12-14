import { useMemo, useState, type ReactNode } from "react"
import { FilterSelect, PillTabs } from "@/components/tv/controls"
import { engineFiiDerivatives, engineFlows, engineFutures, enginePcrSession, useEngineVersion } from "@/data/engine"
import { isLiveFeed, liveCandles, noOiChange, oiSince } from "@/data/live"
import { int, num, oiShort, signed } from "@/lib/format"
import { useOptions } from "@/options/context"
import { Term } from "@/options/Term"
import { Answer, BUILD, buildDirection, signedCr, signedOi, sideName, StatBar, sum, Toolbar, WhyList, type Build, type Tone } from "../common"
import { fiiDiiHistory, futuresSeries, POSITIONS_BY_PARTY, SLOTS_PER_DAY } from "../data/market"
import { buildSession } from "../data/session"
import { skewData } from "../data/vol"
import { BuildupTable, BuildupTiles } from "./BuildupSection"
import { strikeChanges } from "./changes"
import { ConcentrationCard, concentration } from "./Concentration"
import { FiiCard, FiiSegmentsCard } from "./FiiDiiSection"
import { futuresRead, FuturesCard } from "./FuturesSection"
import { PositionsCard } from "./Positions"
import { StrikeOiCard } from "./StrikeOiSection"
import { TrendView } from "./TrendSection"

type Inner = "trend" | "strikes" | "positioning"
type Span = "1h" | "2h" | "day"
const INNER: { value: Inner; label: string }[] = [
  { value: "trend", label: "Trend" },
  { value: "strikes", label: "Strikes" },
  { value: "positioning", label: "Positioning" },
]
const SPAN: Record<Span, { label: string; back: number | null }> = {
  "1h": { label: "Last 1 hour", back: 12 },
  "2h": { label: "Last 2 hours", back: 24 },
  day: { label: "Full day", back: null },
}
const PERIOD: Record<Span, string> = { "1h": "in the last hour", "2h": "in the last 2 hours", day: "since yesterday's close" }

export function FlowTab({ tabs }: { tabs: ReactNode }) {
  const { u, expiry, chain, read } = useOptions()
  const [inner, setInner] = useState<Inner>("trend")
  const [span, setSpan] = useState<Span>("day")
  const [futSpan, setFutSpan] = useState<"1" | "3" | "10">("1")
  const [fiiSpan, setFiiSpan] = useState<"10" | "20" | "40">("20")
  const [side, setSide] = useState<"all" | "CE" | "PE">("all")
  const [picked, setPicked] = useState<Build | null>(null)

  const session = useMemo(() => buildSession(u, expiry, chain), [u, expiry, chain])
  const last = session.times.length - 1
  const start = SPAN[span].back === null ? 0 : last - (SPAN[span].back as number)

  const today = useMemo(() => strikeChanges(chain, session, 0), [chain, session])
  const windowed = useMemo(() => strikeChanges(chain, session, start), [chain, session, start])

  const callOi = session.callOi[last]
  const putOi = session.putOi[last]
  const callVol = sum(chain.map((r) => r.ce.volume))
  const putVol = sum(chain.map((r) => r.pe.volume))
  const pcr = session.pcrOi[last]
  const pcrChg = pcr - session.pcrOi[0]
  const crowd = concentration(chain)
  const skew = skewData(u, chain)

  const weigh = (tone: "up" | "down") => sum(today.filter((r) => buildDirection(r.build, r.side) === tone).map((r) => Math.abs(r.oiChg)))
  const bull = weigh("up")
  const bear = weigh("down")
  const bullShare = (bull / Math.max(1, bull + bear)) * 100
  const tone: Tone = bullShare > 60 ? "up" : bullShare < 40 ? "down" : "watch"
  const callChg = sum(chain.map((r) => r.ce.oiChg))
  const putChg = sum(chain.map((r) => r.pe.oiChg))
  const added = today.reduce((a, b) => (b.oiChg > a.oiChg ? b : a))

  const eng = useEngineVersion()
  // Latest real FII/DII session from the engine when it answers; the sample otherwise.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const fii = useMemo(() => engineFlows()?.at(-1) ?? fiiDiiHistory().at(-1)!, [eng])
  const fiiAgrees = tone !== "watch" && (fii.fii >= 0) === (tone === "up")

  // Real near-month futures OI from the engine (our AngelOne key, via the backend);
  // the sample only while it has none for this index.
  const realFutures = engineFutures(u.symbol)
  const futuresLive = !!realFutures && realFutures.length > 1
  // Through-the-day PCR and call/put OI from the engine's saved readings: today, or the
  // last session after hours. The engine counts OI in shares; the page counts lots.
  const pick = isLiveFeed() ? enginePcrSession(u.symbol) : null
  const trend = useMemo(() => {
    const pts = pick?.points.filter((p) => p.callOi !== null && p.putOi !== null)
    if (!pts || pts.length < 2) return null
    const bars = liveCandles(u.symbol) ?? []
    const spotAt = (t: number) => {
      let c = u.spot
      for (const b of bars) if (b.time * 1000 <= t) c = b.close
      return c
    }
    const lot = u.lotSize || 1
    return {
      ...session,
      times: pts.map((p) => p.t / 1000),
      spot: pts.map((p) => spotAt(p.t)),
      pcrOi: pts.map((p) => p.pcr),
      pcrVol: pts.map(() => NaN), // the engine stores no volume PCR: that line is left out
      callOi: pts.map((p) => Math.round((p.callOi as number) / lot)),
      putOi: pts.map((p) => Math.round((p.putOi as number) / lot)),
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session, u.symbol, u.lotSize, eng])
  const trendDay = pick && !pick.today ? pick.label : ""

  // eslint-disable-next-line react-hooks/exhaustive-deps
  const allFutures = useMemo(() => (futuresLive ? realFutures : futuresSeries(u)), [u, eng])
  const futPoints = useMemo(() => {
    if (!allFutures) return []
    if (!futuresLive) return allFutures.slice(-Number(futSpan) * SLOTS_PER_DAY)
    const days = [...new Set(allFutures.map((p) => p.day))].slice(-Number(futSpan))
    return allFutures.filter((p) => days.includes(p.day))
  }, [allFutures, futSpan, futuresLive])
  const fut = useMemo(() => futuresRead(futPoints), [futPoints])
  const futNote = fut && Math.abs(fut.jump.change) >= 2 ? `Largest OI shift ${fut.jump.to.time}: ${signed(fut.jump.change, 1)}% in 15 min.` : ""
  const futPos = POSITIONS_BY_PARTY.futures[0]
  const longShare = (futPos.long / (futPos.long + futPos.short)) * 100
  // NSE's participant data has no FII futures long/short split; its FII index-futures
  // money (₹ crore, latest session) is real, so that is shown instead.
  const fiiFut = engineFiiDerivatives()?.items.find((x) => x.label === "Index futures") ?? null
  const verb = (v: number) => (v >= 0 ? "buying" : "selling")

  const headline = {
    label: tone === "up" ? "Money leaning bullish" : tone === "down" ? "Money leaning bearish" : "Money is split",
    why: [
      { title: "Why", text: `Put OI changed ${signedOi(putChg)} and call OI ${signedOi(callChg)} today. ${putChg > callChg ? "Puts are growing faster, often read as sellers expecting the index to hold." : "Calls are growing faster, often read as sellers expecting the index to stall."}` },
      { title: "Watch", text: `Floor ${int(read.support)}, ceiling ${int(read.resistance)}: the strikes with the most put and call OI.` },
      {
        title: "Big money (FII)",
        text:
          tone === "watch"
            ? `FII cash flow today: ${signedCr(fii.fii)}. Options activity has no clear side to compare it with.`
            : `FII cash flow of ${signedCr(fii.fii)} ${fiiAgrees ? "agrees with the options activity." : "goes the other way, so treat the signal with caution."}`,
      },
    ],
  }

  const answer =
    inner === "trend" ? (
      <>
        <span className="ui-mono">{num(bullShare, 0)}%</span> of today's OI activity reads bullish; Put/Call ratio <span className="ui-mono">{num(pcr)}</span> (
        {pcrChg >= 0 ? "up" : "down"} <span className="ui-mono">{num(Math.abs(pcrChg))}</span> since the open).
      </>
    ) : inner === "strikes" ? (
      <>
        Biggest build at <span className="ui-mono">{int(added.strike)}</span> {sideName(added.side)} ({signedOi(added.oiChg)}). {num(crowd.topShare, 0)}% of all OI sits in 5 contracts.
      </>
    ) : fut ? (
      <>
        Futures show {BUILD[fut.build].label.toLowerCase()}. FII cash {verb(fii.fii)} {signedCr(fii.fii)} today.
      </>
    ) : (
      <>FII cash {verb(fii.fii)} {signedCr(fii.fii)} today. Futures OI is tracked for NIFTY and BANKNIFTY only.</>
    )

  const stats =
    inner === "trend"
      ? [
          { label: <Term k="PCR">Put/Call (OI)</Term>, value: num(pcr, 3), sub: `${signed(pcrChg, 3)} since the open`, tone: pcr > 1.15 ? ("up" as const) : pcr < 0.85 ? ("down" as const) : undefined },
          { label: "Put/Call (volume)", value: num(putVol / callVol, 3), sub: `${oiShort(putVol)} put · ${oiShort(callVol)} call` },
          { label: "Call OI", value: oiShort(callOi), sub: noOiChange() ? "change: n/a yet" : `${signedOi(callChg)} ${oiSince() ? `since ${oiSince()}` : "today"}` },
          { label: "Put OI", value: oiShort(putOi), sub: noOiChange() ? "change: n/a yet" : `${signedOi(putChg)} ${oiSince() ? `since ${oiSince()}` : "today"}` },
        ]
      : inner === "strikes"
        ? [
            { label: "Bullish share of build-up", value: `${num(bullShare, 0)}%`, tone, sub: "Of today's OI activity" },
            { label: "Top-5 concentration", value: `${num(crowd.topShare, 0)}%`, sub: "OI held by 5 contracts", tone: crowd.topShare > 50 ? ("watch" as const) : undefined },
            { label: "Most OI added", value: `${int(added.strike)} ${sideName(added.side)}`, sub: signedOi(added.oiChg), tone: added.oiChg >= 0 ? ("up" as const) : ("down" as const) },
            { label: <Term k="IV">ATM IV</Term>, value: `${num(skew.atm, 1)}%`, sub: `Skew: ${skew.type.toLowerCase()} (${signed(skew.skewPct, 1)}%)` },
          ]
        : [
            { label: "Futures OI", value: fut ? oiShort(fut.last.oi) : "—", sub: fut ? `${int(fut.last.oi)} contracts` : "NIFTY, BANKNIFTY only" },
            { label: "Futures OI change", value: fut ? `${signed(fut.oiPct, 1)}%` : "—", tone: fut ? (fut.oiPct >= 0 ? ("up" as const) : ("down" as const)) : undefined, sub: "Over this window" },
            { label: "FII cash today", value: signedCr(fii.fii), tone: fii.fii >= 0 ? ("up" as const) : ("down" as const), sub: fii.fii >= 0 ? "Net buyers" : "Net sellers" },
            fiiFut
              ? { label: "FII index futures", value: signedCr(fiiFut.value), tone: fiiFut.value >= 0 ? ("up" as const) : ("down" as const), sub: "Net, latest session" }
              : { label: `FII futures long share${isLiveFeed() ? " (sample)" : ""}`, value: `${num(longShare, 1)}%`, tone: longShare >= 50 ? ("up" as const) : ("down" as const), sub: "Of their index futures" },
          ]

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <Toolbar>
        {tabs}
        <PillTabs<Inner> size="sm" label="Money flow views" value={inner} onChange={setInner} options={INNER} />
        <span className="flex-1" />
        {inner === "positioning" ? (
          <>
            <FilterSelect<"1" | "3" | "10">
              label="Futures time window"
              prefix="Futures"
              value={futSpan}
              onChange={setFutSpan}
              options={[
                { value: "1", label: "Today" },
                { value: "3", label: "Last 3 days" },
                { value: "10", label: "Last 10 days" },
              ]}
            />
            <FilterSelect<"10" | "20" | "40">
              label="FII DII history length"
              prefix="FII/DII"
              value={fiiSpan}
              onChange={setFiiSpan}
              options={[
                { value: "10", label: "10 sessions" },
                { value: "20", label: "20 sessions" },
                { value: "40", label: "40 sessions" },
              ]}
            />
          </>
        ) : (
          <FilterSelect<Span>
            label="Time window"
            prefix="Window"
            value={span}
            onChange={setSpan}
            options={(Object.keys(SPAN) as Span[]).map((s) => ({ value: s, label: SPAN[s].label }))}
          />
        )}
      </Toolbar>

      <Answer tone={tone} label={headline.label} text={answer} why={<WhyList items={headline.why} />} />
      <StatBar items={stats} />

      <div className="flex min-h-0 flex-1 flex-col pt-2">
        {inner === "trend" && <TrendView session={trend ?? session} start={trend ? 0 : start} day={trendDay} live={!!trend} />}

        {inner === "strikes" && (
          <div className="flex min-h-0 flex-1 flex-col gap-3">
            <BuildupTiles rows={windowed} picked={picked} onPick={setPicked} />
            <div className="grid min-h-0 flex-1 gap-x-6 @4xl:grid-cols-2">
              <StrikeOiCard session={session} start={start} />
              <BuildupTable rows={windowed} picked={picked} onPick={setPicked} side={side} onSide={setSide} />
            </div>
            <p className="t-micro shrink-0 font-normal">Build-up compares OI change with premium change {PERIOD[span]}.</p>
          </div>
        )}

        {inner === "positioning" && (
          <div className="flex min-h-0 flex-1 flex-col gap-3">
            <div className="grid min-h-0 flex-1 gap-x-6 @4xl:grid-cols-2">
              <FuturesCard points={futPoints} span={futSpan} symbolNote={futNote} live={futuresLive} />
              <FiiCard days={Number(fiiSpan)} />
            </div>
            <div className="grid shrink-0 gap-x-6 gap-y-3 @4xl:h-[236px] @4xl:grid-cols-3">
              <ConcentrationCard chain={chain} />
              <PositionsCard />
              <FiiSegmentsCard />
            </div>
          </div>
        )}
      </div>
    </div>
  )
}
