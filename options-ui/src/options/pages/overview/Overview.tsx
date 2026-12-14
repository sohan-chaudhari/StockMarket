import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react"
import type { EChartsCoreOption } from "echarts/core"
import { isLiveFeed, liveCandles } from "@/data/live"
import { engineCombos, engineFlows, engineIvRank, enginePcrSession, useEngineVersion } from "@/data/engine"
import { EXPIRIES } from "@/data/mock"
import { engineCall, engineHistory } from "@/options/shared/engineSignal"
import { Layers, RotateCcw } from "lucide-react"
import { FilterMulti, MiniToggle } from "@/components/tv/controls"
import { EChart } from "@/components/tv/EChart"
import { Button } from "@/components/ui/button"
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet"
import { int, num, pct } from "@/lib/format"
import { cn } from "@/lib/utils"
import { useOptions } from "@/options/context"
import { keyLevels } from "@/options/shared/levels"
import { useKept } from "@/options/shared/useKept"
import { istTime } from "../insights/common"
import { fiiDiiHistory } from "../insights/data/market"
import { buildSession } from "../insights/data/session"
import { exposures } from "../insights/data/dealer"
import { ivData, skewData } from "../insights/data/vol"
import { strikeChanges } from "../insights/flow/changes"
import type { Measure } from "../insights/oi/wallsChart"
import { usePaper } from "../paper/store"
import { CandleChart, DEFAULT_LAYERS, LAYERS, TIMEFRAMES } from "../today/CandleChart"
import type { Timeframe } from "../today/candles"
import type { Layer } from "../today/chart"
import { buildToday, type Signal } from "../today/data"
import { PastCallsTable } from "../today/SignalHistory"
import { fiiDiiOption, ladderRows, oiLadderOption, pcrDayOption, smileOption, straddleDayOption, type Box } from "./charts"
import { premiumSeries, spotPath } from "../strategies/straddle"
import { OverviewLayout, type TileId } from "./Layout"
import { CallWhy } from "./CallWhy"
import { KeyNumbers, ModelCall, OiChanges, type KeyRow } from "./Panels"
import { Tile, type TileCtl } from "./Tile"
import { useSize } from "./useSize"

/**
 * The Options home: everything a trader checks first, on one screen, TradingView style.
 * Desktop: drag any divider, fold or maximise any panel (sizes are remembered). Phones: panels stack.
 */
export function Overview() {
  const { u, expiry, chain, read, go, addLeg } = useOptions()
  const { config } = usePaper()
  const eng = useEngineVersion()
  const today = useMemo(() => buildToday(u), [u])
  // Real calls from the Options engine when it answers; the sample calls otherwise.
  const calls = useMemo(() => {
    const now = engineCall(u, expiry.label)
    if (!now) return null
    const past = engineHistory(u, expiry.label) ?? []
    return [now, ...past.filter((s) => s.id !== now.id)]
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [u, expiry.label, eng])
  const ivRank = engineIvRank(u.symbol)
  const ivShown = !isLiveFeed() || ivRank !== null
  const levels = useMemo(() => keyLevels(u, expiry, chain, read), [u, expiry, chain, read])
  const session = useMemo(() => buildSession(u, expiry, chain), [u, expiry, chain])
  const iv = useMemo(() => ivData(u, chain, read.ivRank), [u, chain, read.ivRank])
  const skew = useMemo(() => skewData(u, chain), [u, chain])
  const liveFlows = engineFlows()
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const fii = useMemo(() => (liveFlows?.length ? liveFlows : fiiDiiHistory()).slice(-10), [eng])
  const fiiSample = isLiveFeed() && !liveFlows?.length
  const [oiView, setOiView] = useKept<Measure | "movers">("overview.oiView", "total")
  const measure: Measure = oiView === "movers" ? "total" : oiView
  const [tf, setTf] = useKept<Timeframe>("overview.tf", "5m")
  const [layers, setLayers] = useKept<Layer[]>("overview.layers", DEFAULT_LAYERS)
  const [resetKey, setResetKey] = useState(0)
  const [details, setDetails] = useState(false)
  const signals = calls ?? today.signals
  const signal = signals[0]
  const callSample = isLiveFeed() && !calls
  const desktop = useDesktop()

  const atm = Math.round(u.spot / u.step) * u.step
  const away = (v: number) => `${pct(((v - u.spot) / u.spot) * 100)} away`

  const [strOffset, setStrOffset] = useKept<number>("overview.straddleOffset", 0)
  const [wingSteps, setWingSteps] = useKept<string>("overview.strangleWing", "4")
  const strCentre = atm + strOffset * u.step
  const combo = useMemo(() => {
    const path = spotPath(u, "0")
    const wing = Number(wingSteps) * u.step
    const atm = strCentre
    const s = premiumSeries(u, expiry, { ce: atm, pe: atm }, path).map(Number)
    const g = premiumSeries(u, expiry, { ce: atm + wing, pe: atm - wing }, path).map(Number)
    const names = [`Straddle ${int(atm)}`, `Strangle ${int(atm - wing)}/${int(atm + wing)}`] as [string, string]
    // Real premiums from the engine (nearest expiry only): today, or the last session after hours.
    if (isLiveFeed() && expiry.id === EXPIRIES[0]?.id) {
      const live = engineCombos(u.symbol, [[atm, atm], [atm + wing, atm - wing]])
      const sv = live?.series[String(atm)] ?? []
      const gv = live?.series[`${atm + wing}/${atm - wing}`] ?? []
      if (sv.length >= 2) {
        const bars = liveCandles(u.symbol) ?? []
        const spotAt = (t: number) => {
          let c = u.spot
          for (const b of bars) if (b.time * 1000 <= t) c = b.close
          return Math.round(c)
        }
        const gAt = (t: number) => {
          let v: number | null = null
          for (const p of gv) if (p.t <= t) v = p.v
          return v ?? NaN
        }
        return { live: true, day: live && !live.today ? live.label : "", times: sv.map((p) => istTime(p.t / 1000)), straddle: sv.map((p) => p.v), strangle: sv.map((p) => gAt(p.t)), spot: sv.map((p) => spotAt(p.t)), names }
      }
    }
    return { live: false, day: "", times: path.map((t) => t.label), straddle: s, strangle: g, spot: path.map((t) => Math.round(t.spot)), names }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [u, expiry, strCentre, wingSteps, eng])
  const straddleChart = useCallback((box: Box) => straddleDayOption(combo, box), [combo])

  const builds = useMemo(
    () =>
      strikeChanges(chain, session, 0)
        .filter((c) => c.build !== "NONE")
        .sort((a, b) => Math.abs(b.oiChg) - Math.abs(a.oiChg))
        .slice(0, 24),
    [chain, session],
  )

  // Chart builders take the live panel size, so they always fit.
  const ladder = useCallback(
    (box: Box) => {
      const n = ladderRows(box.h)
      const near = chain.filter((r) => Math.abs(r.strike - atm) <= ((n - 1) / 2) * u.step)
      return oiLadderOption({ rows: near, spot: u.spot, symbol: u.symbol, measure, ceiling: levels.ceiling, floor: levels.floor, box })
    },
    [chain, atm, u.step, u.spot, u.symbol, measure, levels.ceiling, levels.floor],
  )
  // PCR from the engine's snapshots: today, or the last session after hours; the sample otherwise.
  const pcrPick = isLiveFeed() ? enginePcrSession(u.symbol) : null
  const pcrSession = useMemo(() => {
    const pts = pcrPick?.points
    if (!pts) return null
    const bars = liveCandles(u.symbol) ?? []
    const spotAt = (t: number) => {
      let c = u.spot
      for (const b of bars) if (b.time * 1000 <= t) c = b.close
      return c
    }
    return { ...session, times: pts.map((p) => p.t / 1000), pcrOi: pts.map((p) => p.pcr), spot: pts.map((p) => spotAt(p.t)) }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session, u.symbol, eng])
  const pcrDay = pcrPick && !pcrPick.today ? pcrPick.label : ""
  const pcrS = pcrSession ?? session
  const pcrSample = isLiveFeed() && !pcrSession
  const pcrChart = useCallback((box: Box) => pcrDayOption(pcrS, box), [pcrS])
  const atmIv = iv.current
  const smileChart = useCallback((box: Box) => smileOption(skew, u.spot, atmIv, box), [skew, u.spot, atmIv])
  const flowChart = useCallback((box: Box) => fiiDiiOption(fii, box), [fii])

  const pcrNow = pcrS.pcrOi[pcrS.pcrOi.length - 1]
  const pcrOpen = pcrS.pcrOi[0]
  const fiiSum = fii.reduce((s, d) => s + d.fii, 0)
  const diiSum = fii.reduce((s, d) => s + d.dii, 0)

  // PCR, skew and VIX live in their own panel headers and the toolbar, so they are not repeated here.
  const gex = useMemo(() => {
    const g = exposures(u, expiry, chain).gamma
    const above = g.filter((r) => r.strike > u.spot)
    const below = g.filter((r) => r.strike < u.spot)
    const resistance = above.length ? above.reduce((a, b) => (b.call > a.call ? b : a)).strike : null
    const support = below.length ? below.reduce((a, b) => (b.put < a.put ? b : a)).strike : null
    let pin: number | null = null
    if (expiry.days <= 2) {
      const near = chain.filter((r) => Math.abs(r.strike - u.spot) / u.spot <= 0.02)
      pin = near.length ? near.reduce((a, b) => (b.ce.gamma * b.ce.oi + b.pe.gamma * b.pe.oi > a.ce.gamma * a.ce.oi + a.pe.gamma * a.pe.oi ? b : a)).strike : null
    }
    return { resistance, support, pin }
  }, [u, expiry, chain])

  const groups: { title: string; rows: KeyRow[] }[] = [
    {
      title: "Levels",
      rows: [
        {
          label: "Gamma resistance",
          value: gex.resistance === null ? "—" : int(gex.resistance),
          sub: gex.resistance === null ? "" : away(gex.resistance),
          help: "Strike above the index with the most call gamma. Dealer hedging tends to sell into rallies here.",
        },
        {
          label: "Gamma support",
          value: gex.support === null ? "—" : int(gex.support),
          sub: gex.support === null ? "" : away(gex.support),
          help: "Strike below the index with the most put gamma. Dealer hedging tends to buy dips here.",
        },
        {
          label: "Gamma flip",
          value: levels.flip === null ? "—" : int(levels.flip),
          sub: levels.flip === null ? "none nearby" : u.spot > levels.flip ? "calmer above" : "jumpier below",
          help: "Above this level, option dealers' hedging damps moves; below it, their hedging adds to them.",
        },
        {
          label: "Pin",
          value: gex.pin === null ? "—" : int(gex.pin),
          sub: gex.pin === null ? "last 2 days only" : away(gex.pin),
          help: "In the last two days before expiry, the strike with the heaviest gamma near the index often pulls the price towards it.",
        },
        { label: "Max pain", value: int(levels.maxPain), sub: away(levels.maxPain), help: "Strike where option buyers as a group lose the most at expiry. Price often drifts towards it near expiry." },
      ],
    },
    {
      title: "Range to expiry",
      rows: [
        { label: "Expected move", value: `±${int(read.expectedMove)}`, sub: `${int(read.rangeLow)}–${int(read.rangeHigh)}`, help: "How far the index may move by expiry, priced from options (about a 68% range). It is the shaded band on the ruler." },
      ],
    },
    {
      title: "Volatility",
      rows: [
        { label: "ATM IV", value: `${num(iv.current, 1)}%`, sub: iv.regime.toLowerCase(), help: "Implied volatility of at-the-money options: the move the market is pricing in." },
        ...(!ivShown ? [] : [{ label: "IV rank", value: `${read.ivRank}/100`, sub: `${read.ivRank < 35 ? "options cheap" : read.ivRank > 65 ? "options dear" : "normal"}${ivRank ? ` · ${ivRank.days}-day range` : ""}`, meter: read.ivRank, help: ivRank ? `Where today's IV sits between its lowest and highest of the last ${ivRank.days} trading days the engine has recorded (a full year once that history builds up). Low = options cheap, good for buying; high = dear, better for selling.` : "Where today's IV sits in its past-year range. Low = options cheap, good for buying; high = dear, better for selling." }]),
      ],
    },
  ]

  const summary = [
    `Index sits between the floor ${int(levels.floor)} and ceiling ${int(levels.ceiling)}.`,
    !ivShown ? "" : read.ivRank < 35 ? `IV rank ${read.ivRank}: premiums are low for their past-year range.` : read.ivRank > 65 ? `IV rank ${read.ivRank}: premiums are high for their past-year range.` : `IV rank ${read.ivRank}: premiums are near normal.`,
    levels.flip === null ? "" : u.spot > levels.flip ? "Above the gamma flip, moves tend to be calmer." : "Below the gamma flip, moves can be sharper.",
  ]
    .filter(Boolean)
    .join(" ")

  const buildFromCall = () => {
    if (!signal.type) return
    addLeg({ side: "BUY", type: signal.type, strike: signal.strike, price: signal.now })
    go("strategies")
  }

  const tile = (id: TileId, ctl?: TileCtl): ReactNode => {
    switch (id) {
      case "chart":
        return (
          <Tile
            title={`${u.symbol} chart`}
            ctl={ctl}
            onOpen={() => go("today", "chart")}
            openLabel="Open the full chart page"
            bodyClassName="flex"
            actions={
              <>
                <MiniToggle label="Candle timeframe" value={tf} onChange={setTf} options={TIMEFRAMES.map((t) => ({ value: t.value, label: t.value, title: t.label }))} />
                <FilterMulti
                  compact
                  label="Chart layers"
                  summary={
                    <>
                      <Layers className="size-3" />
                      {layers.length}
                    </>
                  }
                  min={0}
                  values={layers}
                  onChange={setLayers}
                  options={LAYERS}
                />
                <Button variant="ghost" size="icon-xs" aria-label="Reset chart view" title="Reset chart view" className="text-faint" onClick={() => setResetKey((n) => n + 1)}>
                  <RotateCcw />
                </Button>
              </>
            }
          >
            <CandleChart compact symbol={u.symbol} candles={today.candles} zones={today.zones} levels={levels} signal={signal} tf={tf} layers={layers} resetKey={resetKey} />
          </Tile>
        )
      case "oi":
        return (
          <Tile
            title={oiView === "movers" ? "Biggest OI changes" : "Open interest by strike"}
            hint={
              oiView === "movers"
                ? "Contracts whose open interest changed most today. Green readings usually help the index rise; red ones push it down."
                : "Blue bars = calls (the biggest is the ceiling). Amber = puts (the biggest is the floor). Dashed line = index now. Change shows only today's new positions."
            }
            ctl={ctl}
            onOpen={() => go("insights", oiView === "movers" ? "flow" : "")}
            actions={
              <MiniToggle
                label="Open interest view"
                value={oiView}
                onChange={setOiView}
                options={[
                  { value: "total", label: "Total", title: "Open interest by strike" },
                  { value: "change", label: "Change", title: "Today's change by strike" },
                  { value: "movers", label: "Movers", title: "Biggest OI changes, with what they usually mean" },
                ]}
              />
            }
          >
            {oiView === "movers" ? <OiChanges rows={builds} /> : <SizedChart build={ladder} label="Call and put open interest by strike" />}
          </Tile>
        )
      case "pcr":
        return (
          <Tile
            title={pcrSample ? "PCR today (sample)" : pcrDay ? `PCR · ${pcrDay}` : "PCR today"}
            hint="Put-call ratio (blue, left scale) with the index (grey) behind it. A rising PCR means more puts are being written, which usually supports the index. Dashed line = 1.0."
            ctl={ctl}
            onOpen={() => go("insights", "flow")}
            actions={<Headline value={num(pcrNow, 2)} change={pcrNow - pcrOpen} digits={2} />}
          >
            <SizedChart build={pcrChart} label="Put-call ratio and index through the day" />
          </Tile>
        )
      case "changes": {
        const step = (d: number) => setStrOffset(Math.max(-10, Math.min(10, strOffset + d)))
        return (
          <Tile
            title={isLiveFeed() && !combo.live ? "Straddle & strangle (sample)" : combo.day ? `Straddle & strangle · ${combo.day}` : "Straddle & strangle"}
            hint={`Combined price of the ${int(strCentre)} call + put (straddle) and of the strangle ${int(Number(wingSteps) * u.step)} points out each side, through the day. Falling = option sellers winning; rising = buyers winning. Use the arrows to move the strike.`}
            ctl={ctl}
            onOpen={() => go("strategies", "straddle")}
            actions={
              <>
                <span role="group" aria-label="Straddle strike" className="flex h-5 items-center rounded-[var(--radius-sm)] bg-[var(--bg-elevated)] text-[11px]">
                  <button type="button" aria-label="Lower strike" onClick={() => step(-1)} className="grid h-full w-4 place-items-center text-secondary-text hover:text-foreground">‹</button>
                  <button type="button" title="Back to at-the-money" onClick={() => setStrOffset(0)} className={cn("ui-mono px-0.5", strOffset === 0 ? "text-foreground" : "text-[var(--status-warning)]")}>
                    {int(strCentre)}
                  </button>
                  <button type="button" aria-label="Higher strike" onClick={() => step(1)} className="grid h-full w-4 place-items-center text-secondary-text hover:text-foreground">›</button>
                </span>
                <MiniToggle
                  label="Strangle width"
                  value={wingSteps}
                  onChange={setWingSteps}
                  options={["2", "4", "6"].map((n) => ({ value: n, label: `±${Number(n) * u.step}`, title: `Strangle ${Number(n) * u.step} points out each side` }))}
                />
              </>
            }
          >
            <SizedChart build={straddleChart} label="Straddle and strangle price through the day" />
          </Tile>
        )
      }
      case "smile":
        return (
          <Tile
            title="IV smile"
            hint="Implied volatility across strikes: puts on the left, calls on the right. A steeper left side means traders pay more for crash protection."
            ctl={ctl}
            onOpen={() => go("insights", "volatility")}
            actions={<span className="ui-mono text-[11px] text-secondary-text">Skew <b className="text-foreground">{num(skew.skewPct, 1)}%</b></span>}
          >
            <SizedChart build={smileChart} label="Implied volatility by strike" />
          </Tile>
        )
      case "flows":
        return (
          <Tile
            title={fiiSample ? "FII / DII (sample)" : "FII / DII"}
            hint="Net cash-market buying (+) or selling (−) by foreign (FII) and domestic (DII) funds, ₹ crore, last 10 sessions. The white dots are both added together."
            ctl={ctl}
            onOpen={() => go("insights", "flow")}
            actions={
              <span className="ui-mono flex gap-2 text-[11px] text-secondary-text" title="Total over the last 10 sessions, ₹ crore">
                <span>
                  FII <b className={fiiSum >= 0 ? "ui-text-green" : "ui-text-red"}>{signedK(fiiSum)}</b>
                </span>
                <span>
                  DII <b className={diiSum >= 0 ? "ui-text-green" : "ui-text-red"}>{signedK(diiSum)}</b>
                </span>
              </span>
            }
          >
            <SizedChart build={flowChart} label="FII and DII net cash flow, last 10 sessions" />
          </Tile>
        )
      case "call":
        return (
          <Tile title={callSample ? "Model call (sample)" : "Model call"} hint="What the model would trade now: entry, stop-loss and three targets. Practice money only." ctl={ctl} onOpen={() => setDetails(true)} openLabel="Why? See the full reasoning">
            <ModelCall signal={signal} strong={config.min_signal_score} onDetails={() => setDetails(true)} onBuild={buildFromCall} />
          </Tile>
        )
      case "numbers":
        return (
          <Tile title="Key numbers" hint="Hover any row for what it means. The ruler shows floor, index and ceiling; the shaded band is the expected move." ctl={ctl}>
            <KeyNumbers groups={groups} summary={summary} ruler={{ spot: u.spot, floor: levels.floor, ceiling: levels.ceiling, maxPain: levels.maxPain, low: read.rangeLow, high: read.rangeHigh }} />
          </Tile>
        )
    }
  }

  return (
    <div className={cn("flex min-h-0 flex-1 flex-col", desktop ? "overflow-hidden" : "ov-pane")}>
      {desktop ? (
        <OverviewLayout tile={tile} />
      ) : (
        // Phones and small tablets: panels stack at sensible fixed heights and the page scrolls.
        <div className="grid grid-cols-1 gap-px bg-border md:grid-cols-2">
          {(["chart", "call", "oi", "numbers", "pcr", "changes", "smile", "flows"] as TileId[]).map((id) => (
            <div key={id} className={cn(id === "chart" ? "h-[340px] md:col-span-2" : id === "numbers" ? "h-[440px]" : "h-[300px]")}>
              {tile(id)}
            </div>
          ))}
        </div>
      )}

      <Sheet open={details} onOpenChange={setDetails}>
        <SheetContent className="z-[100] gap-0 overflow-y-auto data-[side=right]:w-full data-[side=right]:sm:max-w-[460px]">
          <SheetHeader className="border-b border-border">
            <SheetTitle className="t-h2">Why this call</SheetTitle>
            <SheetDescription>What the confidence is built from, why each target and the stop sit where they do, and the risk in rupees. Practice money only.</SheetDescription>
          </SheetHeader>
          <div className="flex flex-col gap-4 p-4">
            <DetailsBody signals={signals} strong={config.min_signal_score} />
          </div>
        </SheetContent>
      </Sheet>
    </div>
  )
}

/** An ECharts chart that rebuilds its option for the panel's live size. */
function SizedChart({ build, label }: { build: (box: Box) => EChartsCoreOption; label: string }) {
  const [ref, box] = useSize<HTMLDivElement>()
  // Round the size so a 1px drag does not redraw the chart.
  const w = Math.round(box.w / 8) * 8
  const h = Math.round(box.h / 8) * 8
  const option = useMemo(() => (w && h ? build({ w, h }) : null), [build, w, h])
  return (
    <div ref={ref} className="absolute inset-0">
      {option && <EChart option={option} height="100%" className="absolute inset-0" label={label} />}
    </div>
  )
}

/** Headline number for a panel header: value plus change since the open. */
function Headline({ value, change, digits }: { value: string; change: number; digits: number }) {
  return (
    <span className="ui-mono text-[11px] text-secondary-text" title="Now, and change since the open">
      <b className="text-foreground">{value}</b> <span className={change >= 0 ? "ui-text-green" : "ui-text-red"}>{(change >= 0 ? "+" : "") + change.toFixed(digits)}</span>
    </span>
  )
}

const signedK = (v: number) => `${v >= 0 ? "+" : "−"}${Math.abs(v) >= 1000 ? `${(Math.abs(v) / 1000).toFixed(1)}k` : int(Math.abs(v))}`

/** Resizable panels need a real pointer and room for four panels side by side: 1200px wide and up. */
function useDesktop() {
  const q = "(min-width: 1200px)"
  const [on, setOn] = useState(() => window.matchMedia(q).matches)
  useEffect(() => {
    const m = window.matchMedia(q)
    const fn = () => setOn(m.matches)
    m.addEventListener("change", fn)
    return () => m.removeEventListener("change", fn)
  }, [])
  return on
}

function DetailsBody({ signals, strong }: { signals: Signal[]; strong: number }) {
  const [picked, setPicked] = useState(signals[0].id)
  const signal = signals.find((s) => s.id === picked) ?? signals[0]
  return (
    <>
      <CallWhy signal={signal} strong={strong} />
      <div className="h-[320px]">
        <h3 className="t-h3 pb-1">Past calls</h3>
        <PastCallsTable signals={signals} selectedId={signal.id} onSelect={setPicked} />
      </div>
    </>
  )
}
