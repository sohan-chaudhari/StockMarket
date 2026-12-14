import { useMemo, useState } from "react"
import { Button } from "@/components/ui/button"
import { FilterSelect, MiniToggle } from "@/components/tv/controls"
import type { OptType, Underlying } from "@/data/mock"
import { int, num, signedInr } from "@/lib/format"
import { cn } from "@/lib/utils"
import { coreRows, decayedPremium, expiryById, expiryOptions, fullChain, legOf, atmOf, shortDate } from "./data"
import {
  DECAY_PRESETS,
  PROFILE_TEXT,
  PROFILE_TITLE,
  TOP_N,
  projectContracts,
  selectTopContracts,
  type DecayContract,
  type PresetId,
  type Recommendation,
} from "./decayProjection"
import { DecayChart } from "./DecayChart"
import { RowActions, StrikeName } from "./shared"
import type { AddToBuilder, ShowInChain } from "./types"

const PROFILE_CLS: Record<Recommendation, { dot: string; text: string }> = {
  EXCELLENT_SELL: { dot: "var(--brand-highlight)", text: "var(--brand-highlight)" },
  GOOD_SELL: { dot: "var(--status-info)", text: "var(--status-info)" },
  MODERATE_SELL: { dot: "var(--status-warning)", text: "var(--status-warning)" },
  RISKY: { dot: "var(--text-primary)", text: "var(--text-primary)" },
  AVOID: { dot: "var(--text-muted)", text: "var(--text-muted)" },
}

const PRESET_ORDER: PresetId[] = ["top5", "comp60", "comp80", "itm50"]

/** Columns: rank, contract, now → checkpoint, ₹ per lot, compression %, chance ITM, score, profile, actions. */
const COLS = "22px minmax(96px,1.1fr) minmax(104px,1fr) minmax(84px,0.8fr) 56px 48px 48px minmax(92px,0.9fr) 132px"

const hhmm = () =>
  new Date().toLocaleTimeString("en-IN", { timeZone: "Asia/Kolkata", hour: "2-digit", minute: "2-digit", hour12: false })

function ProfileCell({ rec }: { rec: Recommendation }) {
  return (
    <span className="inline-flex min-w-0 items-center gap-1.5" title={PROFILE_TITLE[rec]}>
      <span aria-hidden className="size-1.5 shrink-0 rounded-full" style={{ background: PROFILE_CLS[rec].dot }} />
      <span className="truncate" style={{ color: PROFILE_CLS[rec].text }}>
        {PROFILE_TEXT[rec]}
      </span>
    </span>
  )
}

export function TimeDecay({
  u,
  expiryId,
  onExpiry,
  onAdd,
  onShow,
}: {
  u: Underlying
  expiryId: string
  onExpiry: (id: string) => void
  onAdd: AddToBuilder
  onShow: ShowInChain
}) {
  const expiry = expiryById(expiryId)
  const [preset, setPreset] = useState<PresetId>("top5")
  /** null = hold until expiry. */
  const [days, setDays] = useState<number | null>(null)
  /** null = follow the best-ranked row. */
  const [picked, setPicked] = useState<{ strike: number; type: OptType } | null>(null)
  const [stampedAt, setStampedAt] = useState(hhmm)
  // Previous selection (state, not a ref, so it can be read while rendering): a row only leaves the list when a challenger clearly beats it.
  const [memo, setMemo] = useState<{ sig: string; keys: string[] }>({ sig: "", keys: [] })

  const day = Math.min(days ?? expiry.days, expiry.days)
  const atExpiry = day >= expiry.days
  const when = atExpiry ? `by expiry (${shortDate(expiry)})` : `in ${day} ${day === 1 ? "day" : "days"}`
  const core = useMemo(() => coreRows(u, fullChain(u, expiry)), [u, expiry])
  const contracts = useMemo(() => projectContracts(u, expiry, core, day), [u, expiry, core, day])

  const sig = `${preset}|${expiryId}`
  const prevKeys = memo.sig === sig ? memo.keys : []
  const sel = selectTopContracts(contracts, DECAY_PRESETS[preset].filter, prevKeys, TOP_N)
  if (memo.sig !== sig || memo.keys.join("|") !== sel.keys.join("|")) setMemo({ sig, keys: sel.keys })
  const rows = sel.rows
  const best: DecayContract | undefined = rows[0]

  const chosen = picked ?? (best ? { strike: best.strike, type: best.type } : null)
  const chartRow = (chosen && core.find((r) => r.strike === chosen.strike)) || core.find((r) => r.strike === atmOf(u)) || core[0]
  const chartType: OptType = chosen?.type ?? "CE"
  const chartLeg = legOf(chartRow, chartType)
  const chartLater = decayedPremium(u, expiry, chartType, chartRow.strike, chartLeg, day)

  const changePreset = (p: PresetId) => {
    setPreset(p)
    setStampedAt(hhmm())
  }
  const headline = best
    ? `Best decay ${when}: ${int(best.strike)} ${best.type} — a seller keeps ~₹${int(Math.abs(best.perLot))} per lot if ${u.symbol} stays near ${int(u.spot)}`
    : "No contract passes this filter. Press Reset."

  return (
    <div className="@container flex min-h-0 flex-1 flex-col" title="How much premium melts away if the index stays where it is: a seller keeps it.">
      <div className="flex min-h-8 shrink-0 flex-wrap items-center gap-2">
        <FilterSelect
          label="Expiry"
          value={expiryId}
          onChange={(id) => {
            onExpiry(id)
            setPicked(null)
            setStampedAt(hhmm())
          }}
          options={expiryOptions()}
        />
        <MiniToggle
          label="Filter"
          value={preset}
          onChange={changePreset}
          options={PRESET_ORDER.map((p) => ({ value: p, label: DECAY_PRESETS[p].label }))}
        />
        <Button
          size="xs"
          variant="ghost"
          disabled={preset === "top5"}
          onClick={() => changePreset("top5")}
          aria-label="Reset filter to Top 5"
        >
          Reset
        </Button>
        <label
          className="ml-auto flex min-w-[200px] items-center gap-2 text-[12px] text-secondary-text max-sm:ml-0"
          title="Move forward in time to see how much premium is left by then"
        >
          <span>Look ahead</span>
          <input
            type="range"
            min={1}
            max={expiry.days}
            value={day}
            onChange={(e) => {
              const v = Number(e.target.value)
              setDays(v >= expiry.days ? null : v)
            }}
            aria-valuetext={when}
            className="min-w-0 flex-1 accent-[var(--brand-primary)]"
          />
          <span className="ui-mono w-12 text-right text-[12px] text-foreground">{atExpiry ? "Expiry" : `${day}d`}</span>
        </label>
      </div>

      <div className="mt-1.5 flex min-h-0 flex-1 flex-col-reverse justify-end gap-3">
        <div className="flex h-[clamp(140px,26vh,200px)] min-w-0 shrink-0 flex-col gap-1 border-t border-border pt-1.5">
          <p
            className="flex h-5 shrink-0 items-center gap-1.5 truncate text-[12px]"
            title={`${chartRow.strike} ${chartType} is worth ₹${num(chartLeg.ltp)} now and about ₹${num(chartLater)} ${when} if ${u.symbol} stays at ${int(u.spot)}.`}
          >
            <StrikeName strike={chartRow.strike} type={chartType} />
            <span className="ui-mono">₹{num(chartLeg.ltp)}</span>
            <span className="text-secondary-text">→</span>
            <span className="ui-mono">₹{num(chartLater)}</span>
          </p>
          <div className="relative min-h-0 flex-1">
            <DecayChart u={u} expiry={expiry} row={chartRow} type={chartType} day={day} />
          </div>
        </div>

        <div className="flex min-w-0 shrink-0 flex-col gap-0.5">
          <p className="h-4 shrink-0 truncate text-[11px] text-foreground" title={headline}>
            {headline}
          </p>
          <p className="ui-mono h-4 shrink-0 truncate text-[11px] text-secondary-text">
            Exp {expiry.label} · {core.length} strikes · selection {stampedAt} IST
          </p>
          <div role="table" aria-label="Top decay contracts" className="flex flex-col">
            <div
              role="row"
              className="grid h-6 items-center gap-x-1 border-b border-border text-[10px] tracking-[0.04em] text-secondary-text uppercase"
              style={{ gridTemplateColumns: COLS }}
            >
              <span role="columnheader">#</span>
              <span role="columnheader">Contract</span>
              <span role="columnheader" title="Premium today → premium at the checkpoint">Now → {atExpiry ? "Exp" : `${day}d`}</span>
              <span role="columnheader" className="text-right" title="Premium a seller keeps per lot by the checkpoint if the index stays put">Seller keeps</span>
              <span role="columnheader" className="text-right" title="Share of today's premium lost by the checkpoint">Comp.</span>
              <span role="columnheader" className="text-right" title="Chance the contract finishes in the money">ITM</span>
              <span role="columnheader" className="text-right" title="Selling score 0-100">Score</span>
              <span role="columnheader">Profile</span>
              <span role="columnheader" className="sr-only">Trade</span>
            </div>
            {rows.length === 0 && (
              <p className="py-3 text-center text-[12px] text-secondary-text">Nothing passes this filter. Press Reset or widen the chance-ITM limit.</p>
            )}
            {rows.map((c, i) => {
              const on = chosen?.strike === c.strike && chosen?.type === c.type
              const tone = c.type === "CE" ? "var(--oi-call)" : "var(--oi-put)"
              return (
                <div
                  key={c.key}
                  role="row"
                  tabIndex={0}
                  title="Click to chart this contract. Double-click to show it in the chain."
                  onClick={() => setPicked({ strike: c.strike, type: c.type })}
                  onDoubleClick={() => onShow(expiryId, c.strike, c.type)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") setPicked({ strike: c.strike, type: c.type })
                  }}
                  className={cn(
                    "grid h-[30px] cursor-pointer items-center gap-x-1 border-b border-border/60 text-[12px] hover:bg-muted",
                    on && "bg-brand-soft",
                  )}
                  style={{ gridTemplateColumns: COLS }}
                >
                  <span className="ui-mono text-secondary-text">{i + 1}</span>
                  <span className="ui-mono truncate font-semibold whitespace-nowrap" style={{ color: tone }}>
                    {int(c.strike)} {c.type}
                    {c.atm && <span className="ml-1 text-[10px] font-normal text-secondary-text">ATM</span>}
                  </span>
                  <span className="ui-mono whitespace-nowrap text-foreground">
                    {num(c.now, 1)} → {num(c.later, 1)}
                  </span>
                  <span className={cn("ui-mono text-right whitespace-nowrap", c.perLot <= 0 ? "text-up" : "text-down")}>
                    {signedInr(-c.perLot, 0)}
                  </span>
                  <span className="ui-mono text-right text-foreground" title={`Retention ${num(c.retention, 0)}% of premium left`}>
                    {num(c.decayPct, 0)}%
                  </span>
                  <span className="ui-mono text-right text-foreground">{num(c.probItm, 0)}%</span>
                  <span className="ui-mono text-right font-semibold text-foreground">{c.score}</span>
                  <ProfileCell rec={c.recommendation} />
                  <span className="justify-self-end">
                    <RowActions
                      strike={c.strike}
                      type={c.type}
                      sides={["SELL", "BUY"]}
                      onSide={(s) => onAdd({ expiryId, side: s, type: c.type, strike: c.strike, price: c.now })}
                      onShow={() => onShow(expiryId, c.strike, c.type)}
                    />
                  </span>
                </div>
              )
            })}
          </div>
        </div>
      </div>
    </div>
  )
}
