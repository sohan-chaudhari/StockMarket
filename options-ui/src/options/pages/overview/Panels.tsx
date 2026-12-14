import { Check } from "lucide-react"
import { Button } from "@/components/ui/button"
import { int, num, pct } from "@/lib/format"
import { cn } from "@/lib/utils"
import { useOptions } from "@/options/context"
import { BUILD, buildDirection, signedOi } from "../insights/common"
import type { StrikeChange } from "../insights/flow/changes"
import type { Signal } from "../today/data"
import { useSize } from "./useSize"

/* ───────────────────────────── Model call ───────────────────────────── */

/**
 * The model's current call as a price ladder: targets 3→1 above, entry, stop below,
 * with a "Now" row slotted in where the option trades right now.
 */
export function ModelCall({ signal, strong, onDetails, onBuild }: { signal: Signal; strong: number; onDetails: () => void; onBuild: () => void }) {
  const { u } = useOptions()
  if (!signal.type) {
    // "engine-idle" = the engine is connected but makes no calls outside market hours.
    const closed = signal.id === "engine-idle"
    return (
      <div className="flex h-full flex-col gap-2 px-2 pb-2">
        <p className="text-[13px] font-bold text-secondary-text">{closed ? "WAIT · market closed" : "WAIT · no trade now"}</p>
        <p className="text-[12px] text-secondary-text">
          {closed ? "The model makes calls only while the market is open (09:15–15:30 IST, weekdays). The next call comes after the open." : "The model needs a clearer setup before it calls a trade."}
        </p>
        {!closed && <ConfidencePill score={signal.score} strong={strong} />}
        <Button variant="outline" size="xs" className="self-start" onClick={onDetails}>
          Why? Details
        </Button>
      </div>
    )
  }
  const buy = signal.call === "BUY CALL"
  const change = ((signal.now - signal.entry) / signal.entry) * 100
  const vs = (p: number) => ((p - signal.entry) / signal.entry) * 100
  const risk = signal.stop ? signal.entry - signal.stop.premium : null
  const reward = signal.targets[1] ? signal.targets[1].premium - signal.entry : null

  const rows: { group: string; tone: string; name: string; premium: number; index?: number; right: string; rightTone?: string; main: boolean; hit?: boolean; why: string }[] = [
    ...signal.targets.map((t, i) => ({ group: "Target", tone: "ui-text-green", name: `T${i + 1}`, premium: t.premium, index: t.index, right: pct(vs(t.premium), 1), rightTone: "ui-text-green", main: i === 0, hit: i < signal.targetsHit, why: t.why })),
    ...signal.entries.map((e, i) => ({ group: "Entry", tone: "text-[var(--brand-highlight)]", name: e.label, premium: e.premium, index: i === 0 ? signal.spotAt : undefined, right: `${e.fill}% fill`, main: i === 0, why: e.why })),
    ...(signal.stop ? [{ group: "Stop", tone: "ui-text-red", name: "SL", premium: signal.stop.premium, index: signal.stop.index, right: pct(vs(signal.stop.premium), 1), rightTone: "ui-text-red", main: true, why: signal.stop.why }] : []),
  ]
  const GRID = "grid grid-cols-[46px_minmax(52px,1fr)_58px_56px] items-center gap-x-1.5 @[330px]/tile:grid-cols-[52px_minmax(56px,1fr)_62px_52px_56px] @[330px]/tile:gap-x-2"
  const IDX = "hidden text-right @[330px]/tile:block"

  return (
    <div className="flex h-full min-h-0 flex-col gap-1 px-2 pb-1.5">
      <div className="flex items-center gap-2">
        <span className={cn("rounded-full px-2 py-px text-[11px] font-bold tracking-wide", buy ? "bg-[var(--market-green)] text-[var(--text-inverse)]" : "bg-[var(--market-red)] text-white")}>{signal.call}</span>
        <span className="ui-mono text-[13px] font-semibold">
          {int(signal.strike)} {signal.type}
        </span>
        <span className="truncate text-[11px] text-faint">
          {signal.expiryLabel} · {signal.when.split(", ")[1] ?? signal.when}
        </span>
      </div>
      <ConfidencePill score={signal.score} strong={strong} />

      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto ui-scroll text-[12px]">
        <div className={cn(GRID, "h-5 border-b border-border text-[10px] text-faint")}>
          <span />
          <span>Level</span>
          <span className="text-right">Option ₹</span>
          <span className={IDX}>{u.symbol}</span>
          <span className="text-right">vs entry</span>
        </div>
        <div className={cn(GRID, "h-[22px] rounded-[4px] bg-[var(--bg-elevated)] font-semibold")}>
          <span className="pl-1.5 text-[10px] tracking-wider text-foreground uppercase">Now</span>
          <span />
          <span className="ui-mono text-right">{num(signal.now)}</span>
          <span className={cn("ui-mono text-[11px] font-normal text-faint", IDX)}>{int(u.spot)}</span>
          <span className={cn("ui-mono pr-1 text-right", change >= 0 ? "ui-text-green" : "ui-text-red")}>{pct(change, 1)}</span>
        </div>
        {rows.map((r, i) => {
          const first = i === 0 || rows[i - 1].group !== r.group
          return (
            <div key={r.group + r.name} title={r.why} className={cn(GRID, r.main ? "h-[21px]" : "h-[17px] text-[11px] text-secondary-text", first && "mt-0.5 border-t border-border/60")}>
              <span className={cn("text-[10px] font-semibold tracking-wider uppercase", r.tone)}>{first ? r.group : ""}</span>
              <span className={cn("truncate", r.main && "font-medium text-foreground")}>
                {r.name}
                {r.hit && <Check className="ml-1 inline size-3 ui-text-green" aria-label="reached" />}
              </span>
              <span className={cn("ui-mono text-right", r.main && "font-semibold text-foreground")}>{num(r.premium)}</span>
              <span className={cn("ui-mono text-faint", IDX)}>{r.index === undefined ? "" : int(r.index)}</span>
              <span className={cn("ui-mono pr-1 text-right", r.rightTone ?? "text-faint")}>{r.right}</span>
            </div>
          )
        })}
      </div>

      <div className="flex items-center gap-1.5">
        {risk !== null && reward !== null && risk > 0 && (
          <span className="text-[11px] whitespace-nowrap text-secondary-text" title="Reward to target 2 for every ₹1 risked to the stop-loss">
            Reward : risk <b className="ui-mono text-foreground">{(reward / risk).toFixed(1)} : 1</b>
          </span>
        )}
        <span className="flex-1" />
        <Button size="xs" variant="outline" onClick={onBuild}>
          Open in builder
        </Button>
        <Button size="xs" onClick={onDetails}>
          Why?
        </Button>
      </div>
    </div>
  )
}

function ConfidencePill({ score, strong }: { score: number; strong: number }) {
  const word = score >= strong ? "Strong" : score >= 60 ? "Fair" : "Weak"
  const color = score >= strong ? "var(--market-green)" : score >= 60 ? "var(--status-warning)" : "var(--text-muted)"
  return (
    <div className="flex items-center gap-2 text-[11px]" title={`Confidence ${score} of 100. Auto-trade acts from ${strong}.`}>
      <span className="text-secondary-text">Confidence</span>
      <span className="relative h-2 flex-1 rounded-full bg-[var(--bg-elevated)]">
        <span className="absolute inset-y-0 left-0 rounded-full" style={{ width: `${score}%`, background: color }} />
        <span className="absolute -inset-y-[3px] w-0.5 rounded-full bg-foreground" style={{ left: `${strong}%` }} title={`Auto-trade acts from ${strong}`} />
      </span>
      <span className="ui-mono font-semibold whitespace-nowrap">
        {score}
        <span className="font-normal text-faint">/100</span>
      </span>
      <span className="rounded-full px-1.5 py-px font-semibold whitespace-nowrap" style={{ color, background: `color-mix(in oklab, ${color} 16%, transparent)` }}>
        {word}
      </span>
    </div>
  )
}


/** One-line confidence bar: score, a thin bar with the "strong" mark, and a plain word. */
/* ───────────────────────────── Key numbers ───────────────────────────── */

export interface KeyRow {
  label: string
  value: string
  sub?: string
  help: string
  tone?: "up" | "down"
  /** 0–100 for a small meter under the value (IV rank). */
  meter?: number
}

export interface RulerArgs {
  spot: number
  floor: number
  ceiling: number
  maxPain: number
  low: number
  high: number
}

/** Grouped key numbers with a floor-to-ceiling ruler on top; rows stretch or tighten to fill the panel without scrolling. */
export function KeyNumbers({ groups, ruler, summary }: { groups: { title: string; rows: KeyRow[] }[]; ruler: RulerArgs; summary: string }) {
  const [ref, { h }] = useSize<HTMLDivElement>()
  const count = groups.reduce((n, g) => n + g.rows.length, 0)
  const showRuler = h === 0 || h > 300
  const showSummary = h === 0 || h > 330
  const free = h - (showRuler ? 58 : 0) - (showSummary ? 66 : 0) - groups.length * 17
  const rowH = h === 0 ? 20 : Math.max(16, Math.min(23, Math.floor(free / count)))
  return (
    <div ref={ref} className="absolute inset-0 flex flex-col overflow-y-auto [scrollbar-width:thin]">
      {showRuler && <LevelRuler {...ruler} />}
      {groups.map((g) => (
        <section key={g.title}>
          <h4 className="flex h-[17px] items-end px-2 text-[10px] font-semibold uppercase tracking-wider text-faint">{g.title}</h4>
          <dl>
            {g.rows.map((r) => (
              <div
                key={r.label}
                title={r.help}
                style={{ height: rowH }}
                className="flex items-center gap-2 px-2 text-[12px] hover:bg-[var(--row-hover)]"
              >
                <dt className="shrink-0 text-secondary-text">{r.label}</dt>
                <dd className="flex min-w-0 flex-1 items-center justify-end gap-2">
                  {r.sub && <span className="hidden truncate text-[11px] text-faint @[250px]/tile:inline">{r.sub}</span>}
                  {r.meter !== undefined && (
                    <span className="relative hidden h-1 w-10 shrink-0 rounded-full bg-[var(--bg-elevated)] @[220px]/tile:inline-block">
                      <span className="absolute inset-y-0 left-0 rounded-full bg-[var(--brand-highlight)]" style={{ width: `${r.meter}%` }} />
                    </span>
                  )}
                  <b className={cn("ui-mono shrink-0 font-semibold", r.tone === "up" && "ui-text-green", r.tone === "down" && "ui-text-red")}>{r.value}</b>
                </dd>
              </div>
            ))}
          </dl>
        </section>
      ))}
      {showSummary && (
        <p className="mt-auto border-t border-border/60 px-2 py-1.5 text-[11px] leading-snug text-secondary-text">
          <b className="font-semibold text-foreground">In short: </b>
          {summary}
        </p>
      )}
    </div>
  )
}

/** Floor, index and ceiling on one line, with the expected-move band shaded and max pain ticked. */
function LevelRuler({ spot, floor, ceiling, maxPain, low, high }: RulerArgs) {
  const lo = Math.min(floor, low, spot, maxPain)
  const hi = Math.max(ceiling, high, spot, maxPain)
  const pad = (hi - lo) * 0.06
  const x = (v: number) => `${((v - lo + pad) / (hi - lo + 2 * pad)) * 100}%`
  return (
    <div className="shrink-0 px-3 pb-1 pt-2" aria-label={`Floor ${int(floor)}, index ${int(spot)}, ceiling ${int(ceiling)}, max pain ${int(maxPain)}`}>
      <div className="relative h-[46px] text-[10px]">
        <span className="ui-mono absolute top-0 -translate-x-1/2 rounded-[3px] bg-[var(--bg-elevated)] px-1 font-semibold text-foreground" style={{ left: x(spot) }}>
          {int(spot)}
        </span>
        <span className="absolute top-[22px] h-px w-full bg-border" />
        <span
          className="absolute top-[19px] h-[7px] rounded-[2px] bg-[var(--brand-highlight)]/20"
          style={{ left: x(low), width: `calc(${x(high)} - ${x(low)})` }}
          title={`Expected move ${int(low)} – ${int(high)}`}
        />
        <span className="absolute top-[16px] h-[13px] w-[2px] -translate-x-1/2 rounded-full bg-[var(--oi-put)]" style={{ left: x(floor) }} />
        <span className="absolute top-[16px] h-[13px] w-[2px] -translate-x-1/2 rounded-full bg-[var(--oi-call)]" style={{ left: x(ceiling) }} />
        <span className="absolute top-[19px] h-[7px] w-px -translate-x-1/2 bg-[var(--text-secondary)]" style={{ left: x(maxPain) }} title={`Max pain ${int(maxPain)}`} />
        <span className="absolute top-[15px] size-0 -translate-x-1/2 border-x-4 border-t-[5px] border-x-transparent border-t-foreground" style={{ left: x(spot) }} />
        <span className="ui-mono absolute bottom-0 left-0 text-[var(--oi-put)]">Floor {int(floor)}</span>
        <span className="absolute bottom-0 left-1/2 -translate-x-1/2 text-faint">▒ expected move</span>
        <span className="ui-mono absolute bottom-0 right-0 text-[var(--oi-call)]">Ceiling {int(ceiling)}</span>
      </div>
    </div>
  )
}

/* ───────────────────────────── Biggest OI changes ───────────────────────────── */

/** Short build-up names so the reading column never clips; the full name and meaning are in the row tooltip. */
const SHORT: Record<StrikeChange["build"], string> = { LB: "Long build", SB: "Short build", SC: "Short cover", LU: "Long unwind", NONE: "—" }

/** Contracts with the largest open-interest change today; shows as many rows as the panel fits, no scrollbar. */
export function OiChanges({ rows }: { rows: StrikeChange[] }) {
  const [ref, { w, h }] = useSize<HTMLDivElement>()
  const fit = h === 0 ? 8 : Math.max(2, Math.floor((h - 20) / 20))
  const shown = rows.slice(0, fit)
  const peak = Math.max(1, ...shown.map((r) => Math.abs(r.oiChg)))
  const wide = w === 0 || w >= 250
  return (
    <div ref={ref} className="absolute inset-0 overflow-hidden">
      <table className="w-full table-fixed text-[12px]">
        <colgroup>
          <col className={wide ? "w-[64px]" : "w-[36%]"} />
          <col className={wide ? "w-[58px]" : "w-[34%]"} />
          <col className={wide ? "w-[48px]" : "w-[30%]"} />
          {wide && <col />}
        </colgroup>
        <thead className="text-[10px] text-faint">
          <tr className="h-[18px] [&>th]:px-1.5 [&>th]:font-normal">
            <th className="text-left">Strike</th>
            <th className="text-right">OI change</th>
            <th className="text-right">Price</th>
            {wide && <th className="text-left">Reading</th>}
          </tr>
        </thead>
        <tbody>
          {shown.map((b) => {
            const dir = buildDirection(b.build, b.side)
            const toneCls = dir === "up" ? "ui-text-green" : dir === "down" ? "ui-text-red" : "text-secondary-text"
            const color = b.side === "CE" ? "var(--oi-call)" : "var(--oi-put)"
            return (
              <tr key={`${b.strike}${b.side}`} title={`${BUILD[b.build].label}: ${BUILD[b.build].meaning}`} className="h-[19px] border-t border-border/50 hover:bg-[var(--row-hover)] [&>td]:px-1.5">
                <td className="ui-mono truncate">
                  {int(b.strike)} <span style={{ color }}>{b.side}</span>
                </td>
                <td className="ui-mono relative text-right">
                  <span
                    aria-hidden
                    className="absolute inset-y-[4px] right-0 rounded-l-[2px]"
                    style={{ width: `${(Math.abs(b.oiChg) / peak) * 100}%`, background: color, opacity: 0.16 }}
                  />
                  <span className="relative">{signedOi(b.oiChg)}</span>
                </td>
                <td className={cn("ui-mono text-right", b.pricePct >= 0 ? "ui-text-green" : "ui-text-red")}>{pct(b.pricePct, 0)}</td>
                {wide && <td className={cn("truncate pl-1 text-[11px]", toneCls)}>{SHORT[b.build]}</td>}
              </tr>
            )
          })}
        </tbody>
      </table>
    </div>
  )
}
