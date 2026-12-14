import { MetricCard, Panel, EmptyState } from '../ui'
import { Sparkline } from '../viz'
import { theme } from '../../lib/theme'
import { formatINR, formatPct, toNum } from '../../lib/format'

/**
 * The overview of what the user actually owns: value, invested capital, gains, and the
 * investor's own XIRR. Every figure is derived server-side from the ledger (ADR-056/057)
 * and every caveat the server raised is shown, never hidden.
 */

function money(value) {
  const n = toNum(value)
  return n == null ? '—' : formatINR(n, 0)
}

function signedMoney(value) {
  const n = toNum(value)
  if (n == null) return { text: '—', color: theme.text.muted }
  const sign = n > 0 ? '+' : ''
  return {
    text: `${sign}${formatINR(n, 0)}`,
    color: n > 0 ? theme.positive.base : n < 0 ? theme.negative.base : theme.text.primary,
  }
}

function pctText(value) {
  const n = toNum(value)
  return n == null ? '—' : formatPct(n, 2)
}

/** A subtle surface + shadow so the headline numbers read as cards, not as floating text. */
const CARD = 'bg-[rgba(255,255,255,0.02)] shadow-[0_2px_8px_rgba(0,0,0,0.3)]'

export default function LedgerOverview({ summary, snapshots = [], id }) {
  if (!summary) return null

  const totals = summary.totals ?? {}
  const perf = summary.performance ?? {}
  const disclosure = summary.disclosure ?? []
  const trend = (snapshots ?? []).filter((s) => toNum(s.value) != null)
  const trendFirst = trend.length ? toNum(trend[0].value) : null
  const trendLast = trend.length ? toNum(trend[trend.length - 1].value) : null
  const trendChangePct = (trendFirst && trendLast != null) ? ((trendLast - trendFirst) / trendFirst) * 100 : null
  const trendUp = (trendChangePct ?? 0) >= 0
  const unrealised = signedMoney(totals.unrealised_gain)
  const realised = signedMoney(totals.realised_gain)
  const invested = toNum(totals.invested)
  const value = toNum(totals.value)
  const gainPct = invested && value != null && invested > 0
    ? ((value - invested) / invested) * 100
    : null

  if (!totals.n_holdings) {
    return (
      <Panel title="Your holdings" subtitle="What you actually own, valued on the latest NAV">
        <EmptyState
          title="No holdings recorded yet"
          reason="Add a purchase to see your value, gains and XIRR — all computed from your own transactions, not a model."
          hint="You can enter just the amount and the NAV if you do not know the units."
        />
      </Panel>
    )
  }

  return (
    <Panel id={id} title="Your holdings" subtitle={`Valued ${summary.as_of} · ${totals.n_holdings} fund${totals.n_holdings === 1 ? '' : 's'}`}>
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
        <MetricCard label="Current value" value={money(totals.value)} color="blue" index={0}
          className={CARD} />
        <MetricCard label="Invested" value={money(totals.invested)} index={1} className={CARD} />
        <MetricCard
          label="Unrealised gain"
          value={unrealised.text}
          color={toNum(totals.unrealised_gain) > 0 ? 'green' : toNum(totals.unrealised_gain) < 0 ? 'red' : 'default'}
          change={gainPct == null ? undefined : Number(gainPct.toFixed(2))}
          changeLabel={gainPct == null ? undefined : 'on cost'}
          index={2}
          className={CARD}
        />
        <MetricCard
          label="Realised gain"
          value={realised.text}
          color={toNum(totals.realised_gain) > 0 ? 'green' : toNum(totals.realised_gain) < 0 ? 'red' : 'default'}
          index={3}
          className={CARD}
        />
        <MetricCard label="Your XIRR" value={pctText(perf.xirr_pct)} suffix="/ yr" color="purple"
          index={4} className={CARD} />
        <MetricCard
          label="Time-weighted"
          value={pctText(perf.twr_annualised_pct ?? perf.twr_pct)}
          suffix="/ yr"
          color="purple"
          index={5}
          className={CARD}
        />
      </div>

      <p className="mt-3 text-[10px] leading-relaxed" style={{ color: theme.text.muted }}>
        <strong style={{ color: theme.text.secondary }}>XIRR</strong> is your money-weighted
        return — it reflects when you actually invested.{' '}
        <strong style={{ color: theme.text.secondary }}>Time-weighted</strong> strips out
        cash-flow timing and measures the portfolio itself. Both are shown{' '}
        <em>annualised</em> so they can be compared; they differ, and both are honest.
        {toNum(perf.twr_pct) != null && (
          <> Cumulative time-weighted over the window: {formatPct(perf.twr_pct, 2)}.</>
        )}
        {toNum(perf.window_days) ? ` Window: ${perf.window_days} days.` : ''}
        {perf.xirr_reason && (
          <> XIRR is unavailable: {perf.xirr_reason}.</>
        )}
      </p>

      {disclosure.length > 0 && (
        <ul className="mt-3 flex flex-col gap-1.5">
          {disclosure.map((d, i) => (
            <li
              key={i}
              className="rounded-md border px-3 py-2 text-[11px] leading-relaxed"
              style={{
                color: theme.warning.light,
                borderColor: theme.warning.border,
                background: theme.warning.bgSoft,
              }}
            >
              {d}
            </li>
          ))}
        </ul>
      )}

      {/* Value over time. We record one snapshot per day, so this is real history — and it says
          plainly that it only starts from when the ledger was connected. */}
      {trend.length >= 2 && (
        <div className="mt-3 flex items-center justify-between gap-4 rounded-lg border px-4 py-3"
          style={{ borderColor: theme.border.whiteLow, background: 'rgba(255,255,255,0.015)' }}>
          <div className="min-w-0">
            <div className="text-[10px] uppercase tracking-wider" style={{ color: theme.text.muted }}>
              Value over time
            </div>
            <div className="mt-0.5 text-[11px]" style={{ color: theme.text.secondary }}>
              {trend[0].valuation_date} → {trend[trend.length - 1].valuation_date}
              <span className="ml-2" style={{ color: trendUp ? theme.positive.base : theme.negative.base }}>
                {trendUp ? '+' : ''}{trendChangePct == null ? '—' : formatPct(trendChangePct, 2)}
              </span>
            </div>
            <div className="mt-0.5 text-[10px]" style={{ color: theme.text.muted }}>
              {trend.length} daily snapshot{trend.length === 1 ? '' : 's'} — history starts when
              you connected your holdings.
            </div>
          </div>
          <Sparkline values={trend.map((s) => s.value)} width={160} height={40}
            color={trendUp ? theme.positive.base : theme.negative.base} />
        </div>
      )}
    </Panel>
  )
}
