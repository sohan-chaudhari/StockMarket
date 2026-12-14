/** Auto-trade settings: plain labels, help text and the same ranges the live product validates. */

export interface Config {
  auto_execute_enabled: boolean
  min_signal_score: number
  capital_per_signal_pct: number
  max_lots_per_order: number
  max_concurrent_orders: number
  daily_target_pct: number
  max_daily_loss_pct: number
  use_analytics_tp_sl: boolean
  tp_sl_mode: "managed" | "fixed"
  default_sl_pct: number
  default_tp_pct: number
  min_rr_ratio: number
  trailing_sl_enabled: boolean
  trailing_sl_trigger_pct: number
  trailing_sl_distance_pct: number
  breakeven_sl_trigger_pct: number
  max_drawdown_pct: number
  drawdown_reset_daily: boolean
  max_single_trade_loss_pct: number
  max_consecutive_losses: number
  revenge_cooldown_hours: number
  post_sl_cooldown_secs: number
  post_sl_score_threshold: number
  profit_cooldown_secs: number
  loss_cooldown_secs: number
  max_daily_algo_trades: number
  hold_exit_profit_pct: number
  hold_exit_minutes: number
  flip_score_threshold: number
  exhaustion_exit_enabled: boolean
  sizing_boost_enabled: boolean
  win_streak_boost_enabled: boolean
  expiry_day_lot_reduction_pct: number
  expiry_day_min_score: number
  blind_close_minutes: number
}

export const DEFAULT_CONFIG: Config = {
  auto_execute_enabled: true,
  min_signal_score: 85,
  capital_per_signal_pct: 5,
  max_lots_per_order: 5,
  max_concurrent_orders: 5,
  daily_target_pct: 3,
  max_daily_loss_pct: 3,
  use_analytics_tp_sl: true,
  tp_sl_mode: "managed",
  default_sl_pct: 20,
  default_tp_pct: 30,
  min_rr_ratio: 1.2,
  trailing_sl_enabled: true,
  trailing_sl_trigger_pct: 12,
  trailing_sl_distance_pct: 7,
  breakeven_sl_trigger_pct: 6,
  max_drawdown_pct: 15,
  drawdown_reset_daily: true,
  max_single_trade_loss_pct: 3,
  max_consecutive_losses: 3,
  revenge_cooldown_hours: 2,
  post_sl_cooldown_secs: 300,
  post_sl_score_threshold: 95,
  profit_cooldown_secs: 180,
  loss_cooldown_secs: 600,
  max_daily_algo_trades: 3,
  hold_exit_profit_pct: 60,
  hold_exit_minutes: 10,
  flip_score_threshold: 85,
  exhaustion_exit_enabled: true,
  sizing_boost_enabled: false,
  win_streak_boost_enabled: false,
  expiry_day_lot_reduction_pct: 50,
  expiry_day_min_score: 92,
  blind_close_minutes: 15,
}

type KeysOf<V> = { [K in keyof Config]: Config[K] extends V ? K : never }[keyof Config]
export type NumberKey = KeysOf<number>
export type BoolKey = KeysOf<boolean>

export type Field =
  | { kind: "number"; key: NumberKey; label: string; min: number; max: number; unit: string; help: string; whole?: boolean; zeroOff?: boolean }
  | { kind: "toggle"; key: BoolKey; label: string; help: string }
  | { kind: "choice"; key: "tp_sl_mode"; label: string; help: string; options: { value: Config["tp_sl_mode"]; label: string }[] }

export interface Group {
  id: "basic" | "risk" | "advanced"
  title: string
  hint: string
  sections: { title: string; note?: string; fields: Field[] }[]
}

const n = (key: NumberKey, label: string, min: number, max: number, unit: string, help: string, extra: { whole?: boolean; zeroOff?: boolean } = {}): Field => ({
  kind: "number",
  key,
  label,
  min,
  max,
  unit,
  help,
  ...extra,
})
const t = (key: BoolKey, label: string, help: string): Field => ({ kind: "toggle", key, label, help })

export const GROUPS: Group[] = [
  {
    id: "basic",
    title: "Basic",
    hint: "Which signals to trade, how much money to use, when to stop for the day.",
    sections: [
      {
        title: "Entry",
        fields: [
          n("min_signal_score", "Minimum match score", 50, 100, "of 100", "A signal must score at least this to be traded. Below 70 is noisy. Most people use 75–90."),
          n("capital_per_signal_pct", "Budget per trade", 0.5, 100, "% of balance", "5% of ₹10 lakh is ₹50,000 per trade. Bigger means bigger gains and bigger losses. Suggested 3–10%."),
          n("max_lots_per_order", "Most lots in one order", 1, 200, "lots", "A hard cap, whatever the budget per trade works out to. Suggested 2–10.", { whole: true }),
          n("max_concurrent_orders", "Most open positions", 1, 5, "positions", "No new order, by you or by auto-trade, while this many positions are open. Suggested 1–5.", { whole: true }),
        ],
      },
      {
        title: "Daily limits",
        fields: [
          n("daily_target_pct", "Stop after daily profit of", 0.5, 10, "%", "Auto-trade pauses for the day once today's booked profit reaches this. It restarts next morning."),
          n("max_daily_loss_pct", "Stop after daily loss of", 0.5, 10, "%", "No new entries once today's booked loss reaches this. Suggested 2–5%."),
        ],
      },
    ],
  },
  {
    id: "risk",
    title: "Risk",
    hint: "Stop-loss, target and the safety brakes.",
    sections: [
      {
        title: "Stop-loss and target",
        note: "Auto-trade never places a stop closer than 10 points or 12% of the price, even if you set less.",
        fields: [
          t("use_analytics_tp_sl", "Place levels from market analysis", "Uses buy and sell zones, open-interest walls and daily range. When off, only your two percentages below are used."),
          {
            kind: "choice",
            key: "tp_sl_mode",
            label: "Who controls the levels",
            help: "Managed: analysis may adjust them after entry but never widens your stop-loss. Fixed: your percentages, exactly.",
            options: [
              { value: "managed", label: "Managed (never widens stop)" },
              { value: "fixed", label: "Fixed (my % exactly)" },
            ],
          },
          n("default_sl_pct", "Backup stop-loss", 2, 40, "% of entry", "Used when analysis has no level. 20% on a ₹100 entry puts the stop at ₹80. Suggested 15–25%."),
          n("default_tp_pct", "Backup target", 2, 100, "% of entry", "Used when analysis has no level. 30% on a ₹100 entry puts the target at ₹130. Suggested 25–50%."),
          n("min_rr_ratio", "Minimum reward for the risk", 1, 3, "× risk", "1.0 means the target is as far as the stop. Trades offering less are skipped. Suggested 1.2–2.0."),
        ],
      },
      {
        title: "Protecting a winning trade",
        fields: [
          t("trailing_sl_enabled", "Trailing stop-loss", "The stop moves up as the trade gains, and never back down or below your entry price."),
          n("trailing_sl_trigger_pct", "Start trailing at profit of", 5, 20, "%", "The gain needed before the stop starts following. Suggested 8–15%."),
          n("trailing_sl_distance_pct", "Trail distance", 5, 20, "% of entry", "How far behind the price the stop sits. Should be smaller than the start level. Suggested 5–10%."),
          n("breakeven_sl_trigger_pct", "Move stop to entry at profit of", 3, 10, "%", "After this gain the stop moves to your entry price, so a reversal costs nothing. Suggested 5–8%."),
        ],
      },
      {
        title: "Loss brakes",
        fields: [
          n("max_single_trade_loss_pct", "Most to lose on one trade", 0.5, 10, "% of balance", "Skips trades that could lose more, and closes a trade whose open loss reaches this. Suggested 2–5%."),
          n("max_drawdown_pct", "Stop if account value falls from peak by", 2, 25, "%", "15% on a ₹10 lakh peak stops entries after a ₹1.5 lakh fall. Suggested 10–20%."),
          t("drawdown_reset_daily", "Measure that fall from each morning", "On: counts only today's fall. Off: counts from your all-time high, which can keep auto-trade blocked for a long time."),
          n("max_consecutive_losses", "Losses in a row before a break", 1, 6, "losses", "Counted for today only. Suggested 2–4.", { whole: true }),
          n("revenge_cooldown_hours", "Length of that break", 0.5, 12, "hours", "Stops you chasing losses. Suggested 1–3 hours."),
        ],
      },
      {
        title: "After a stop-loss",
        fields: [
          n("post_sl_cooldown_secs", "Wait after a stop-loss", 120, 3600, "seconds", "No new trade on that index for this long. 300 seconds is 5 minutes.", { whole: true }),
          n("post_sl_score_threshold", "Match score needed after a stop-loss", 70, 100, "of 100", "A higher bar for the next entry. Suggested 88–95."),
        ],
      },
    ],
  },
  {
    id: "advanced",
    title: "Advanced",
    hint: "Fine tuning. The defaults are sensible; leave these alone unless you know why you are changing them.",
    sections: [
      {
        title: "Re-entering the same strike",
        fields: [
          n("profit_cooldown_secs", "Wait after a win", 60, 1800, "seconds", "Pause before trading the same strike again. Suggested 120–300.", { whole: true }),
          n("loss_cooldown_secs", "Wait after a loss", 120, 3600, "seconds", "Pause before trading the same strike again. Suggested 300–900.", { whole: true }),
          n("max_daily_algo_trades", "Most auto-trades per strike per day", 0, 8, "trades", "Stops the same strike being recycled. Suggested 2–4.", { whole: true, zeroOff: true }),
        ],
      },
      {
        title: "When the signal goes quiet or turns",
        fields: [
          n("hold_exit_profit_pct", "Book if this far to target", 40, 85, "% of the way", "When the signal says wait, close a trade that has covered this much of the distance to target. Suggested 60–75."),
          n("hold_exit_minutes", "Close a quiet trade after", 3, 20, "minutes", "Longest a trade is kept after the signal goes quiet. Suggested 5–15.", { whole: true }),
          n("flip_score_threshold", "Score needed to reverse a trade", 70, 100, "of 100", "An opposite signal this strong closes your position. Suggested 80–90."),
          t("exhaustion_exit_enabled", "Exit when the trend is overstretched", "When trend strength goes above 44, open positions are closed and the same direction is frozen until it cools down."),
        ],
      },
      {
        title: "Position size",
        fields: [
          t("sizing_boost_enabled", "Allow bigger size for strong signals", "Up to 1.5× your budget per trade when the score and trend are strong. Off means every trade uses exactly your budget."),
          t("win_streak_boost_enabled", "Add 10% lots after 3 wins", "Resets on any loss."),
        ],
      },
      {
        title: "Expiry day and safety nets",
        fields: [
          n("expiry_day_lot_reduction_pct", "Cut lots on expiry day by", 0, 80, "%", "Prices move very fast on expiry day. 50% means half the usual lots. Suggested 40–60.", { zeroOff: true }),
          n("expiry_day_min_score", "Match score needed on expiry day", 0, 100, "of 100", "Only used on expiry day. Suggested 90–95.", { zeroOff: true }),
          n("blind_close_minutes", "Close if no live price for", 1, 120, "minutes", "If a strike drops out of the price feed, it is closed at the last known price after this long."),
        ],
      },
    ],
  },
]
