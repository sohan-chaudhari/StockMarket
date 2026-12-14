import { FilterSelect } from "@/components/tv/controls"
import { Switch } from "@/components/ui/switch"
import { cn } from "@/lib/utils"
import { Help } from "./Help"
import type { Config, Field } from "./settings"

/** Form values: numbers are kept as typed text until saved. */
export type Draft = Partial<Record<keyof Config, string | boolean>>


/**
 * Production-recommended values, taken from the midpoint of the "Suggested" ranges in
 * settings.ts and the legacy PaperTradingPanel. Shown as a muted "rec X" hint on each row.
 */
export const RECOMMENDED: Partial<Record<keyof Config, number | boolean>> = {
  min_signal_score: 85,
  capital_per_signal_pct: 5,
  max_lots_per_order: 5,
  max_concurrent_orders: 3,
  daily_target_pct: 3,
  max_daily_loss_pct: 3,
  use_analytics_tp_sl: true,
  default_sl_pct: 20,
  default_tp_pct: 30,
  min_rr_ratio: 1.6,
  trailing_sl_trigger_pct: 12,
  trailing_sl_distance_pct: 7,
  breakeven_sl_trigger_pct: 6,
  max_drawdown_pct: 15,
  max_single_trade_loss_pct: 3,
  max_consecutive_losses: 3,
  revenge_cooldown_hours: 2,
  post_sl_cooldown_secs: 300,
  post_sl_score_threshold: 90,
  profit_cooldown_secs: 180,
  loss_cooldown_secs: 600,
  max_daily_algo_trades: 3,
  hold_exit_profit_pct: 65,
  hold_exit_minutes: 10,
  flip_score_threshold: 85,
  exhaustion_exit_enabled: true,
  expiry_day_lot_reduction_pct: 50,
  expiry_day_min_score: 92,
}

export function recText(key: keyof Config): string | null {
  const r = RECOMMENDED[key]
  if (r === undefined) return null
  return typeof r === "boolean" ? (r ? "on" : "off") : String(r)
}

export function fieldError(f: Field, value: string | boolean | undefined) {
  if (f.kind !== "number") return null
  const text = String(value ?? "").trim()
  const n = Number(text)
  if (!text || !Number.isFinite(n)) return "Enter a number."
  if (n < f.min || n > f.max) return `Must be ${f.min} to ${f.max}.`
  if (f.whole && !Number.isInteger(n)) return "Must be a whole number."
  return null
}


export function SettingField({
  field: f,
  value,
  warning,
  dirty,
  onChange,
}: {
  field: Field
  value: string | boolean | undefined
  warning?: string
  /** Edited but not saved yet. */
  dirty?: boolean
  onChange: (v: string | boolean) => void
}) {
  const id = `set-${f.key}`
  const error = fieldError(f, value)
  const rangeId = `${id}-range`
  const rec = recText(f.key)

  const label = (
    <div className="flex min-w-0 flex-1 items-center gap-1">
      {dirty && (
        <span
          role="img"
          aria-label="Unsaved change"
          title="Unsaved change"
          className="size-1.5 shrink-0 rounded-full bg-warn"
        />
      )}
      <label
        htmlFor={id}
        title={f.help}
        className="min-w-0 truncate text-[12px] text-foreground"
      >
        {f.label}
      </label>
      <Help label={f.label} text={f.help} />
    </div>
  )

  const recHint = rec !== null && (
    <span
      className="shrink-0 text-[11px] text-secondary-text tabular-nums"
      title={`Recommended: ${rec}`}
    >
      rec {rec}
    </span>
  )

  if (f.kind === "toggle") {
    return (
      <div className="flex h-7 items-center gap-2">
        {label}
        {recHint}
        <Switch
          id={id}
          size="sm"
          checked={value === true}
          onCheckedChange={onChange}
          className="shrink-0"
        />
      </div>
    )
  }

  if (f.kind === "choice") {
    return (
      <div className="flex h-7 items-center gap-2">
        {label}
        <FilterSelect
          label={f.label}
          value={String(value) as Config["tp_sl_mode"]}
          onChange={onChange}
          options={f.options}
          className="h-6 max-w-[160px] shrink-0 text-[11px]"
        />
      </div>
    )
  }

  const text = String(value ?? "")
  const n = Number(text)
  const range = `Allowed ${f.min}–${f.max} ${f.unit}${f.zeroOff ? " · 0 = off" : ""}`

  const off = rec !== null && Number(rec) !== n

  return (
    <div>
      <div className="flex h-7 items-center gap-2">
        {label}
        {off && (
          <button
            type="button"
            onClick={() => onChange(String(rec))}
            title={`Recommended ${rec} ${f.unit}. Click to use it.`}
            className="shrink-0 rounded-full px-1.5 text-[11px] text-secondary-text tabular-nums hover:bg-[var(--tv-pill)] hover:text-foreground"
          >
            rec {rec}
          </button>
        )}
        <div
          className={cn(
            "flex h-6 w-[92px] shrink-0 items-center rounded-[5px] border border-[var(--border-default)] bg-[var(--bg-elevated)] pr-1.5 focus-within:border-[var(--brand-primary)]",
            error && "border-[var(--market-red)]"
          )}
          title={range}
        >
          <input
            id={id}
            className="ui-mono h-full w-full min-w-0 bg-transparent px-1.5 text-right text-[12px] outline-none"
            inputMode="decimal"
            aria-invalid={!!error}
            aria-describedby={rangeId}
            value={text}
            onChange={(e) => onChange(e.target.value)}
          />
          <span className="shrink-0 text-[11px] text-secondary-text">{shortUnit(f.unit)}</span>
        </div>
      </div>
      <p id={rangeId} className="sr-only">
        {range}
      </p>
      {error && (
        <p role="alert" className="ui-text-red -mt-0.5 pb-0.5 text-right text-[10px] leading-tight">
          {error} {range}
        </p>
      )}
      {!error && warning && <p className="-mt-0.5 pb-0.5 text-[10px] leading-snug text-warn">{warning}</p>}
    </div>
  )
}

const UNIT: Record<string, string> = { seconds: "s", second: "s", minutes: "min", minute: "min", hours: "h", hour: "h", "of 100": "/100" }
/** Short unit for the input suffix; the full unit stays in the tooltip. */
function shortUnit(unit: string) {
  if (UNIT[unit]) return UNIT[unit]
  if (unit.startsWith("%")) return "%"
  if (unit === "×" || unit.length <= 3) return unit
  return ""
}
