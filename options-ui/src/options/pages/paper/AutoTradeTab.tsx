import { useRef, useState } from "react"
import { toast } from "sonner"
import { Signal } from "@/components/tv/layout"
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog"
import { Switch } from "@/components/ui/switch"
import { cn } from "@/lib/utils"
import { useOptions } from "@/options/context"
import {
  ADX_GOOD_FROM,
  ADX_HELP,
  ADX_STRETCHED_ABOVE,
  trendZone,
} from "@/options/shared/rules"
import { Checklist } from "./Checklist"
import { autoStatus, buildChecks, type Check } from "./checks"
import { fmtTime, SIGNAL, TODAY } from "./data"
import { account } from "./derive"
import { Help } from "./Help"
import { RailSection, SettingsForm, useSettingsDraft } from "./SettingsForm"
import { setPaper, usePaper } from "./store"

export function AutoTradeTab() {
  const { positions, go } = useOptions()
  const state = usePaper()
  const form = useSettingsDraft()
  const [resetting, setResetting] = useState(false)
  const settings = useRef<HTMLDivElement>(null)

  const c = state.config
  const checks = buildChecks(state, positions)
  const status = autoStatus(checks)
  const count = (s: Check["state"]) =>
    checks.filter((x) => x.state === s).length
  const summary = `Trades NIFTY · max ${c.max_concurrent_orders} open · stops at −${c.max_daily_loss_pct}% day`

  const setAuto = (on: boolean) => {
    setPaper((s) => ({ config: { ...s.config, auto_execute_enabled: on } }))
    toast.success(on ? "Auto-trade turned on" : "Auto-trade turned off", {
      description: on
        ? "It will act on the next signal that passes every check."
        : "Open positions keep their stop-loss and target.",
    })
  }

  const act = (a: NonNullable<Check["action"]>) => {
    if (a === "enable") setAuto(true)
    else if (a === "positions") go("paper", "positions")
    else if (a === "reset-baseline") setResetting(true)
    else if (a === "override-target")
      setPaper(() => ({ targetOverrideDay: TODAY }))
    else
      settings.current?.scrollIntoView({ behavior: "smooth", block: "start" })
  }

  return (
    <>
      <div className="@container flex min-h-0 flex-1 overflow-hidden rounded-[6px] border border-[var(--border-default)] bg-[var(--bg-card)]">
        <aside className="flex w-[300px] shrink-0 flex-col overflow-y-auto border-r border-[var(--border-default)] @[1400px]:w-[340px]">
          <RailSection title="Auto-trade">
            <div className="flex items-center gap-2">
              <Switch id="auto-switch" checked={c.auto_execute_enabled} onCheckedChange={setAuto} />
              <label htmlFor="auto-switch" className="text-[13px] font-semibold">
                {c.auto_execute_enabled ? "On" : "Off"}
              </label>
              <Help label="Auto-trade" text="Places paper trades on NIFTY when a signal passes every check. BANKNIFTY and FINNIFTY are not auto-traded." />
              <span className="ml-auto text-[12px]">
                <Signal tone={status.tone}>{status.label}</Signal>
              </span>
            </div>
            <p className="mt-1.5 text-[11px] leading-snug text-secondary-text">{summary}</p>
          </RailSection>

          <RailSection title="Latest signal" aside={<span className="ui-mono text-[11px] text-faint">{fmtTime(SIGNAL.at)} IST</span>}>
            <p className="mb-2 truncate text-[12px] text-foreground" title={`${SIGNAL.label}, market ${SIGNAL.mood.toLowerCase()}`}>
              {SIGNAL.label} <span className="text-secondary-text">· market {SIGNAL.mood.toLowerCase()}</span>
            </p>
            <div className="flex flex-col gap-2.5">
              <Meter
                label="Match score"
                help="How many of the market conditions line up behind this signal, out of 100. The marker is your minimum."
                value={SIGNAL.score}
                max={100}
                marker={c.min_signal_score}
                good={SIGNAL.score >= c.min_signal_score}
                note={`min ${c.min_signal_score}`}
              />
              <Meter
                label="Trend strength"
                help={ADX_HELP}
                value={SIGNAL.trend}
                max={60}
                zone={[ADX_GOOD_FROM, ADX_STRETCHED_ABOVE]}
                good={trendZone(SIGNAL.trend) === "good"}
                note={`good ${ADX_GOOD_FROM}–${ADX_STRETCHED_ABOVE}`}
              />
            </div>
          </RailSection>

          <RailSection
            title="Why is it not trading?"
            aside={
              <span className="text-[11px] text-secondary-text">
                <span className="ui-text-red">{count("blocked")}</span> · <span className="text-warn">{count("wait")}</span> · <span className="ui-text-green">{count("pass")}</span>
              </span>
            }
          >
            <Checklist checks={checks} onAction={act} />
          </RailSection>
        </aside>

        <div ref={settings} className="flex min-h-0 min-w-0 flex-1 flex-col">
          <SettingsForm form={form} />
        </div>
      </div>

      <AlertDialog open={resetting} onOpenChange={setResetting}>
        <AlertDialogContent className="z-[100]">
          <AlertDialogHeader>
            <AlertDialogTitle className="t-h2">
              Reset drawdown baseline?
            </AlertDialogTitle>
            <AlertDialogDescription>
              The fall will be measured from your account value now, which
              unblocks auto-trade until it falls that far again. Only do this if
              you accept the losses so far. It cannot be undone.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep the block</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              onClick={() => {
                setPaper((s) => ({
                  peakAtReset: {
                    value: account(positions, s.closed).equity,
                    closed: s.closed.length,
                  },
                }))
                toast.success("Drawdown baseline reset")
              }}
            >
              Reset baseline
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  )
}

function Meter({
  label,
  help,
  value,
  max,
  marker,
  zone,
  good,
  note,
}: {
  label: string
  help: string
  value: number
  max: number
  marker?: number
  zone?: [number, number]
  good: boolean
  note: string
}) {
  const at = (n: number) => `${Math.min(100, (n / max) * 100)}%`
  return (
    <div>
      <div className="flex h-5 items-center justify-between gap-2">
        <span className="flex items-center gap-0.5 text-[11px] text-foreground">
          {label}
          <Help label={label} text={help} />
        </span>
        <span className="text-[10px] text-secondary-text">
          <b
            className={cn(
              "ui-mono text-[12px]",
              good ? "ui-text-green" : "text-warn"
            )}
          >
            {value}
          </b>{" "}
          · {note}
        </span>
      </div>
      <div
        className="relative mt-0.5 h-1 rounded-full bg-[var(--bg-elevated)]"
        aria-hidden
      >
        {zone && (
          <span
            className="absolute inset-y-0 bg-up-soft"
            style={{ left: at(zone[0]), width: at(zone[1] - zone[0]) }}
          />
        )}
        <span
          className={cn(
            "absolute inset-y-0 left-0 rounded-full",
            good ? "bg-up" : "bg-warn"
          )}
          style={{ width: at(value) }}
        />
        {marker != null && (
          <span
            className="absolute -inset-y-1 w-0.5 bg-foreground"
            style={{ left: at(marker) }}
          />
        )}
      </div>
    </div>
  )
}
