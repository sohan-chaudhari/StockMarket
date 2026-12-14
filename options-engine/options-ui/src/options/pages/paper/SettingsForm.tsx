import { useEffect, useRef, useState, type ReactNode } from "react"
import { toast } from "sonner"
import { Button } from "@/components/ui/button"
import { cn } from "@/lib/utils"
import { DEFAULT_CONFIG, GROUPS, type Config, type Field } from "./settings"
import { RECOMMENDED, SettingField, fieldError, type Draft } from "./SettingField"
import { setPaper, usePaper } from "./store"

const FIELDS = GROUPS.flatMap((g) => g.sections.flatMap((s) => s.fields))
const BY_KEY = new Map<keyof Config, Field>(
  FIELDS.map((f): [keyof Config, Field] => [f.key, f])
)

const toDraft = (c: Config): Draft =>
  Object.fromEntries(
    FIELDS.map((f) => [
      f.key,
      f.kind === "number" ? String(c[f.key]) : c[f.key],
    ])
  )

/** Cross-field things that are allowed but probably not what the user means. */
function warnings(d: Draft): Partial<Record<keyof Config, string>> {
  const out: Partial<Record<keyof Config, string>> = {}
  if (
    d.trailing_sl_enabled &&
    Number(d.trailing_sl_distance_pct) >= Number(d.trailing_sl_trigger_pct)
  )
    out.trailing_sl_distance_pct =
      "This should be smaller than the start level, or the stop starts out at your entry price or lower."
  const sl = Number(d.default_sl_pct)
  if (sl > 0 && sl < 12)
    out.default_sl_pct =
      "Auto-trade will widen this to 12% when it places a trade."
  const tp = Number(d.default_tp_pct)
  if (tp > 0 && sl > 0 && tp / Math.max(sl, 12) < Number(d.min_rr_ratio))
    out.default_tp_pct =
      "With your stop-loss, this target is below your minimum reward, so backup-level trades would be skipped."
  return out
}

/**
 * The five settings cards. Every field from settings.ts is placed here; any field not listed
 * below is collected into "Other" so nothing can silently disappear.
 */
const SECTIONS: {
  id: string
  title: string
  purpose: string
  keys: (keyof Config)[]
}[] = [
  {
    id: "entry",
    title: "Entry rules",
    purpose:
      "Which signals are strong enough to trade, and how many positions can be open.",
    keys: [
      "min_signal_score",
      "expiry_day_min_score",
      "post_sl_score_threshold",
      "max_concurrent_orders",
    ],
  },
  {
    id: "size",
    title: "Position size",
    purpose: "How much of your balance one trade may use, and the lot caps.",
    keys: [
      "capital_per_signal_pct",
      "max_lots_per_order",
      "expiry_day_lot_reduction_pct",
      "sizing_boost_enabled",
      "win_streak_boost_enabled",
    ],
  },
  {
    id: "levels",
    title: "Stop-loss & targets",
    purpose:
      "Stops are never placed closer than 10 points or 12% of price, even if set lower.",
    keys: [
      "tp_sl_mode",
      "use_analytics_tp_sl",
      "default_sl_pct",
      "default_tp_pct",
      "min_rr_ratio",
      "trailing_sl_enabled",
      "trailing_sl_trigger_pct",
      "trailing_sl_distance_pct",
      "breakeven_sl_trigger_pct",
    ],
  },
  {
    id: "daily",
    title: "Daily limits",
    purpose: "When auto-trade stops for the day, and when it stops for longer.",
    keys: [
      "daily_target_pct",
      "max_daily_loss_pct",
      "max_drawdown_pct",
      "drawdown_reset_daily",
      "max_single_trade_loss_pct",
      "max_consecutive_losses",
      "revenge_cooldown_hours",
    ],
  },
  {
    id: "cooldowns",
    title: "Cool-downs & exits",
    purpose: "How long to wait between trades, and when to get out early.",
    keys: [
      "post_sl_cooldown_secs",
      "profit_cooldown_secs",
      "loss_cooldown_secs",
      "max_daily_algo_trades",
      "hold_exit_profit_pct",
      "hold_exit_minutes",
      "flip_score_threshold",
      "exhaustion_exit_enabled",
      "blind_close_minutes",
    ],
  },
]

const placed = new Set(SECTIONS.flatMap((s) => s.keys))
const LAYOUT = [
  ...SECTIONS,
  ...(FIELDS.some((f) => !placed.has(f.key))
    ? [
        {
          id: "other",
          title: "Other",
          purpose: "Settings not yet grouped.",
          keys: FIELDS.filter((f) => !placed.has(f.key)).map((f) => f.key),
        },
      ]
    : []),
].map((s) => ({
  ...s,
  fields: s.keys.map((k) => BY_KEY.get(k)).filter((f): f is Field => !!f),
}))

/** Owns the draft copy of the settings. Shared by the status strip (Save, Reset) and the form. */
export function useSettingsDraft() {
  const { config } = usePaper()
  const [draft, setDraft] = useState<Draft>(() => toDraft(config))

  const saved = toDraft(config)
  const changed = FIELDS.filter((f) => draft[f.key] !== saved[f.key]).length
  const invalid = FIELDS.filter((f) => fieldError(f, draft[f.key]))
  const warn = warnings(draft)

  const save = () => {
    if (invalid.length) {
      document.getElementById(`set-${invalid[0].key}`)?.focus()
      return
    }
    const values = Object.fromEntries(
      FIELDS.map((f) => [
        f.key,
        f.kind === "number" ? Number(draft[f.key]) : draft[f.key],
      ])
    ) as Partial<Config>
    setPaper((s) => ({ config: { ...s.config, ...values } }))
    setDraft(toDraft({ ...config, ...values }))
    toast.success("Settings saved")
  }

  return {
    draft,
    setDraft,
    saved,
    changed,
    invalid,
    warn,
    save,
    discard: () => setDraft(saved),
    resetDefaults: () => setDraft(toDraft(DEFAULT_CONFIG)),
    /** Fills every recommended value as unsaved changes; nothing is written until Save. */
    recommend: () =>
      setDraft((d) => ({
        ...d,
        ...(Object.fromEntries(
          Object.entries(RECOMMENDED).map(([k, v]) => [
            k,
            typeof v === "number" ? String(v) : v,
          ])
        ) as Draft),
      })),
  }
}

export type SettingsDraft = ReturnType<typeof useSettingsDraft>

/** A titled band inside the status rail. No border box: sections are split by hairlines. */
export function RailSection({ title, aside, children }: { title: string; aside?: ReactNode; children: ReactNode }) {
  return (
    <section className="border-b border-[var(--border-default)] px-3 py-2.5 last:border-b-0">
      <header className="mb-1.5 flex h-5 items-center justify-between gap-2">
        <h2 className="text-[11px] font-semibold tracking-wide text-secondary-text uppercase">{title}</h2>
        {aside}
      </header>
      {children}
    </section>
  )
}

/**
 * One continuous settings sheet: a sticky section index on top, then each section as a band
 * (title + purpose, fields in an aligned 1–3 column grid). Save bar is pinned to the bottom.
 */
export function SettingsForm({ form }: { form: SettingsDraft }) {
  const { draft, saved, changed, invalid, warn, discard, save, setDraft, recommend, resetDefaults } = form
  const scroller = useRef<HTMLDivElement>(null)
  const [active, setActive] = useState(LAYOUT[0].id)

  useEffect(() => {
    const root = scroller.current
    if (!root) return
    const io = new IntersectionObserver(
      (entries) => {
        const top = entries.filter((e) => e.isIntersecting).sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top)[0]
        if (top) setActive(top.target.id.replace("sec-", ""))
      },
      { root, rootMargin: "0px 0px -70% 0px" },
    )
    root.querySelectorAll("section[id^=sec-]").forEach((el) => io.observe(el))
    return () => io.disconnect()
  }, [])

  const jump = (id: string) => {
    setActive(id)
    scroller.current?.querySelector(`#sec-${id}`)?.scrollIntoView({ behavior: "smooth", block: "start" })
  }

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault()
        save()
      }}
      noValidate
      className="flex min-h-0 flex-1 flex-col"
    >
      <nav aria-label="Settings sections" className="flex h-9 shrink-0 items-center gap-1 overflow-x-auto border-b border-[var(--border-default)] px-3 [scrollbar-width:none]">
        <span className="mr-2 shrink-0 text-[12px] font-semibold text-foreground">Settings</span>
        {LAYOUT.map((s) => {
          const errs = s.fields.filter((f) => invalid.includes(f)).length
          return (
            <button
              key={s.id}
              type="button"
              onClick={() => jump(s.id)}
              className={cn(
                "flex h-[26px] shrink-0 items-center gap-1.5 rounded-full px-3 text-[12px] transition-colors",
                active === s.id ? "bg-[var(--tv-pill-on)] text-[var(--tv-pill-on-text)]" : "text-secondary-text hover:bg-[var(--tv-pill)] hover:text-foreground",
              )}
            >
              {s.title}
              {errs > 0 && <span className="size-1.5 rounded-full bg-[var(--market-red)]" aria-label={`${errs} to fix`} />}
            </button>
          )
        })}
      </nav>

      <div ref={scroller} className="@container/set min-h-0 flex-1 overflow-y-auto">
        {LAYOUT.map((s) => (
          <section key={s.id} id={`sec-${s.id}`} className="scroll-mt-0 border-b border-[var(--border-default)] px-3 pt-2.5 pb-2 last:border-b-0">
            <header className="mb-1 flex min-w-0 items-baseline gap-3">
              <h3 className="shrink-0 text-[13px] font-semibold text-foreground">{s.title}</h3>
              <p className="min-w-0 truncate text-[11px] text-secondary-text" title={s.purpose}>
                {s.purpose}
              </p>
            </header>
            <div className="grid grid-cols-1 gap-x-8 @[720px]/set:grid-cols-2 @[1180px]/set:grid-cols-3">
              {s.fields.map((f) => (
                <div key={f.key} className="min-w-0 border-b border-[var(--border-default)]/60 py-0.5">
                  <SettingField
                    field={f}
                    value={draft[f.key]}
                    warning={warn[f.key]}
                    dirty={draft[f.key] !== saved[f.key]}
                    onChange={(v) => setDraft((d) => ({ ...d, [f.key]: v }))}
                  />
                </div>
              ))}
            </div>
          </section>
        ))}
      </div>

      <div className="flex h-9 shrink-0 items-center gap-2 border-t border-[var(--border-default)] bg-[var(--bg-card)] px-3 text-[12px]">
        <span role="status" className="min-w-0 flex-1 truncate text-secondary-text">
          {invalid.length ? (
            <span className="ui-text-red">
              Fix {invalid.length} highlighted box{invalid.length > 1 ? "es" : ""}
            </span>
          ) : changed ? (
            <span className="text-foreground">
              {changed} unsaved change{changed > 1 ? "s" : ""}
            </span>
          ) : (
            "All changes saved"
          )}
        </span>
        <Button type="button" variant="ghost" size="sm" className="h-7 px-2.5 text-[12px]" title="Fill every setting with its recommended value as unsaved changes" onClick={recommend}>
          Use recommended
        </Button>
        <Button type="button" variant="ghost" size="sm" className="h-7 px-2.5 text-[12px]" onClick={resetDefaults}>
          Reset to defaults
        </Button>
        <span className="mx-1 h-4 w-px bg-[var(--border-default)]" />
        <Button type="button" variant="outline" size="sm" className="h-7 px-3 text-[12px]" disabled={!changed} onClick={discard}>
          Discard
        </Button>
        <Button type="submit" size="sm" className="h-7 px-4 text-[12px]" disabled={!changed}>
          Save
        </Button>
      </div>
    </form>
  )
}
