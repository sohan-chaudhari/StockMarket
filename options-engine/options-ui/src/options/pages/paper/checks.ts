/**
 * "Why is it not trading?" One list that merges the live product's execution status
 * (account blocks) and its signal diagnostic (gate by gate).
 */
import type { Position } from "@/data/mock"
import { inr, int, num, signedInr } from "@/lib/format"
import { ADX_GOOD_FROM, ADX_STRETCHED_ABOVE, ENTRY_WINDOW, inEntryWindow, nextEntryDay, trendZone } from "../../shared/rules"
import { account } from "./derive"
import { fmtTime, istDay, NIFTY_LOT, NOW, SIGNAL, START_CAPITAL, TODAY, type Trade } from "./data"
import type { PaperState } from "./store"

export type CheckState = "blocked" | "wait" | "pass"

export interface Check {
  id: string
  state: CheckState
  title: string
  detail: string
  action?: "enable" | "positions" | "reset-baseline" | "override-target" | "settings"
  /** Seconds left on a timed pause. */
  seconds?: number
}

const rupees = (n: number) => inr(n, 0)

/** Fall from the account-value peak the drawdown brake measures from. A reset moves that peak to the value at the time. */
function drawdown(state: PaperState, closed: Trade[], equity: number, startOfDay: number) {
  const reset = state.peakAtReset
  // `closed` is newest first, so trades closed since a reset are at the front.
  const since = reset ? closed.length - reset.closed : closed.length
  let peak = Math.max(reset ? reset.value : startOfDay, equity)
  let running = START_CAPITAL + closed.slice(since).reduce((a, t) => a + t.pnl, 0)
  for (const t of closed.slice(0, since).sort((a, b) => a.exitAt - b.exitAt)) {
    running += t.pnl
    if (reset || !state.config.drawdown_reset_daily || istDay(t.exitAt) === TODAY) peak = Math.max(peak, running)
  }
  return peak > 0 ? Math.max(0, ((peak - equity) / peak) * 100) : 0
}

export function buildChecks(state: PaperState, positions: Position[]): Check[] {
  const c = state.config
  const a = account(positions, state.closed)
  const checks: Check[] = []
  const add = (x: Check) => checks.push(x)

  add(
    c.auto_execute_enabled
      ? { id: "switch", state: "pass", title: "Auto-trade is switched on", detail: "Confirmed signals are traded for you with paper money." }
      : { id: "switch", state: "blocked", title: "Auto-trade is switched off", detail: "Nothing is placed automatically until you turn it on.", action: "enable" },
  )
  add({ id: "access", state: "pass", title: "Your account can paper trade", detail: "Access is active and paper trading is not under maintenance." })
  add(
    inEntryWindow(NOW)
      ? { id: "hours", state: "pass", title: `Inside the ${ENTRY_WINDOW} entry window`, detail: "Auto-trade can place new trades now." }
      : { id: "hours", state: "wait", title: `Outside the ${ENTRY_WINDOW} entry window`, detail: `Auto-trade only enters between ${ENTRY_WINDOW} IST (it skips the choppy opening hour and the last 30 minutes). Next window: ${nextEntryDay(NOW)}.` },
  )

  /* the latest signal */
  const short = c.min_signal_score - SIGNAL.score
  add(
    short <= 0
      ? { id: "score", state: "pass", title: "Signal is strong enough", detail: `Latest match score ${SIGNAL.score}, your minimum is ${c.min_signal_score}.` }
      : { id: "score", state: "wait", title: "Signal is not strong enough yet", detail: `Latest match score ${SIGNAL.score}, your minimum is ${c.min_signal_score}. It needs ${num(short, 0)} more points.`, action: "settings" },
  )
  const t = SIGNAL.trend
  const zone = trendZone(t)
  add(
    zone === "sideways"
      ? { id: "trend", state: "wait", title: "Market is moving sideways", detail: `Trend strength is ${t}. Directional trades need at least ${ADX_GOOD_FROM} to avoid back-and-forth losses.` }
      : zone === "stretched"
        ? { id: "trend", state: "blocked", title: "Trend is overstretched", detail: `Trend strength is ${t}, above the limit of ${ADX_STRETCHED_ABOVE}. Entries here often reverse at once.` }
        : { id: "trend", state: "pass", title: "Trend strength is in the good zone", detail: `${t}, inside ${ADX_GOOD_FROM} to ${ADX_STRETCHED_ABOVE}.` },
  )
  add({
    id: "exhaustion",
    state: "pass",
    title: "Trend has not run out",
    detail: c.exhaustion_exit_enabled
      ? "No sign of an overstretched move, so neither direction is frozen."
      : "This protection is turned off in your settings.",
  })
  add({ id: "flow", state: "pass", title: "Enough traders are positioned this way", detail: "Open interest and money flow are above the minimum needed." })
  add({
    id: "confirm",
    state: "wait",
    title: "Signal needs one more confirmation",
    detail: `A signal must hold for 2 checks in a row. ${SIGNAL.label} has held for ${SIGNAL.confirmations}.`,
  })
  add(
    SIGNAL.rewardRisk >= c.min_rr_ratio
      ? { id: "rr", state: "pass", title: "Reward is worth the risk", detail: `Target is ${SIGNAL.rewardRisk}× the stop distance; you ask for at least ${c.min_rr_ratio}×.` }
      : { id: "rr", state: "wait", title: "Reward is too small for the risk", detail: `Target is only ${SIGNAL.rewardRisk}× the stop distance; you ask for ${c.min_rr_ratio}×.`, action: "settings" },
  )

  /* your account */
  add(
    positions.length < c.max_concurrent_orders
      ? { id: "slots", state: "pass", title: "You have room for another position", detail: `${positions.length} open, limit ${c.max_concurrent_orders}.` }
      : { id: "slots", state: "blocked", title: "Too many open positions", detail: `You hold ${positions.length} and your limit is ${c.max_concurrent_orders}. Close one or raise the limit.`, action: "positions" },
  )
  const budget = (Math.max(0, a.available) * c.capital_per_signal_pct) / 100
  const lotCost = SIGNAL.premium * NIFTY_LOT
  add(
    budget >= lotCost
      ? { id: "money", state: "pass", title: "Enough money for one lot", detail: `Budget per trade ${rupees(budget)}, one lot costs about ${rupees(lotCost)}.` }
      : { id: "money", state: "blocked", title: "Budget is smaller than one lot", detail: `Budget per trade is ${rupees(budget)} but one lot costs about ${rupees(lotCost)}.`, action: "settings" },
  )

  const base = a.startOfDay || START_CAPITAL
  const lossPct = (Math.max(0, -a.today) / base) * 100
  add(
    lossPct < c.max_daily_loss_pct
      ? { id: "dayloss", state: "pass", title: "Within today's loss limit", detail: `Today ${signedInr(a.today, 0)}. Entries stop at a ${c.max_daily_loss_pct}% loss.` }
      : { id: "dayloss", state: "blocked", title: "Daily loss limit reached", detail: `Down ${lossPct.toFixed(1)}% today (limit ${c.max_daily_loss_pct}%). Entries restart tomorrow.` },
  )
  const gainPct = (a.today / base) * 100
  const overridden = state.targetOverrideDay === TODAY
  add(
    gainPct >= c.daily_target_pct && !overridden
      ? { id: "target", state: "blocked", title: "Daily profit target reached", detail: `Up ${gainPct.toFixed(1)}% today (target ${c.daily_target_pct}%). Resumes 9:15 AM IST tomorrow.`, action: "override-target" }
      : { id: "target", state: "pass", title: overridden ? "Daily target ignored for today" : "Daily profit target not reached", detail: `Today ${gainPct.toFixed(1)}% of a ${c.daily_target_pct}% target.` },
  )
  const dd = drawdown(state, state.closed, a.equity, a.startOfDay)
  add(
    dd < c.max_drawdown_pct
      ? { id: "drawdown", state: "pass", title: "Account value is close enough to its peak", detail: `Down ${dd.toFixed(1)}% from ${state.peakAtReset ? "your reset baseline or later" : c.drawdown_reset_daily ? "today's" : "your all-time"} high; limit ${c.max_drawdown_pct}%.` }
      : { id: "drawdown", state: "blocked", title: "Account value has fallen too far from its peak", detail: `Down ${dd.toFixed(1)}% (limit ${c.max_drawdown_pct}%).`, action: "reset-baseline" },
  )

  const today = state.closed.filter((x) => istDay(x.exitAt) === TODAY).sort((x, y) => y.exitAt - x.exitAt)
  let streak = 0
  while (streak < today.length && today[streak].pnl <= 0) streak++
  const left = (at: number, secs: number) => Math.max(0, Math.round(secs - (NOW - at) / 1000))
  const streakLeft = streak >= c.max_consecutive_losses ? left(today[0].exitAt, c.revenge_cooldown_hours * 3600) : 0
  add(
    streakLeft > 0
      ? { id: "streak", state: "blocked", title: "Break after a losing streak", detail: `${streak} losses in a row today (limit ${c.max_consecutive_losses}). Last one closed at ${fmtTime(today[0].exitAt)}.`, seconds: streakLeft }
      : { id: "streak", state: "pass", title: "No losing streak", detail: `${int(streak)} losses in a row today; a break starts at ${c.max_consecutive_losses}.` },
  )
  const lastStop = today.find((x) => x.reason === "SL_HIT" || x.reason === "MAX_LOSS_EXIT")
  const stopLeft = lastStop ? left(lastStop.exitAt, lastStop.reason === "SL_HIT" ? c.post_sl_cooldown_secs : c.loss_cooldown_secs) : 0
  add(
    lastStop && stopLeft > 0
      ? { id: "cooloff", state: "blocked", title: "Cooling off after a stop-loss", detail: `${lastStop.contract} stopped out at ${fmtTime(lastStop.exitAt)}. After this, a score of ${c.post_sl_score_threshold} is needed.`, seconds: stopLeft }
      : { id: "cooloff", state: "pass", title: "No cool-off running", detail: lastStop ? `Last stop-loss was at ${fmtTime(lastStop.exitAt)}; the pause has ended.` : "No stop-loss today." },
  )
  add({
    id: "expiry",
    state: "pass",
    title: "Not an expiry day",
    detail: c.expiry_day_min_score > 0 ? `On expiry day a score of ${c.expiry_day_min_score} is needed and lots are cut by ${c.expiry_day_lot_reduction_pct}%.` : "Expiry-day rules apply only on the expiry date.",
  })
  return checks
}

/** The one-line summary shown at the top of the page. */
export function autoStatus(checks: Check[]): { tone: "up" | "down" | "watch" | undefined; label: string; text: string } {
  if (checks.find((x) => x.id === "switch")?.state === "blocked") return { tone: undefined, label: "Auto-trade off", text: "Nothing will be placed automatically." }
  const blocked = checks.filter((x) => x.state === "blocked")
  if (blocked.length)
    return { tone: "down", label: "Auto-trade on, blocked", text: `${blocked[0].title}${blocked.length > 1 ? ` (+${blocked.length - 1} more)` : ""}.` }
  const waiting = checks.filter((x) => x.state === "wait")
  if (waiting.length) return { tone: "watch", label: "Auto-trade on, waiting", text: `${waiting[0].title}.` }
  return { tone: "up", label: "Auto-trade on", text: "All checks pass. Watching for signals." }
}
