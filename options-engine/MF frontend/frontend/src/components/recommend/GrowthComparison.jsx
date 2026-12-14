/**
 * GrowthComparison — the proof: what ₹10,000 would have become.
 *
 * Renders **realised history** for the recommended book, each allocated fund, the
 * NIFTY 50 total-return index, and a 60/40 equity/commodity counterfactual — all
 * on one chart, with the risk numbers underneath. The point the owner asked for:
 * show that the equity did the growing while gold/silver cushioned the fall.
 *
 * Nothing here is simulated; every point comes from the `/growth` endpoint, which
 * reads stored NAV and stored index closes.
 */
import { useMemo, useState } from 'react'
import {
  LineChart, Line, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer,
} from 'recharts'
import { Panel, Badge, EmptyState } from '../ui'
import { theme } from '../../lib/theme'
import { formatINR } from '../../lib/format'
import { tooltipItemSorter } from '../../lib/chartOrder'

// Fixed, distinguishable colours for the "story" series. Chosen to be separable at
// a glance and at the same lightness, so no line reads as more important than
// another: blue (you), gold (NIFTY), violet (a 60/40), green (equity),
// teal (gold/silver).
const SERIES_STYLE = {
  portfolio: { color: '#7BA8D0', width: 2.8, dash: null, rank: 0 },
  nifty: { color: '#C9B473', width: 1.8, dash: '6 3', rank: 1 },
  sixty_forty: { color: '#BE95FF', width: 1.8, dash: '2 3', rank: 2 },
  equity_sleeve: { color: '#5CD68A', width: 1.2, dash: null, rank: 4 },
  commodity_sleeve: { color: '#08BDBA', width: 1.2, dash: null, rank: 5 },
}
const FUND_COLOR = '#5B6B80'

const nPct = (v, d = 2) => (v == null ? '—' : `${Number(v).toFixed(d)}%`)
const sgn = (v, d = 2) => (v == null ? '—' : `${v >= 0 ? '+' : ''}${Number(v).toFixed(d)}%`)

function StatRow({ label, s, colour, strong }) {
  if (!s) return null
  return (
    <tr style={{ borderTop: '1px solid rgba(148,163,184,0.08)' }}>
      <td className="py-1.5 pr-3">
        <span className="inline-flex items-center gap-2">
          <span className="inline-block h-2 w-2 rounded-full" style={{ background: colour }} />
          <span className={strong ? 'font-semibold' : ''} style={{ color: strong ? theme.text.primary : theme.text.secondary }}>
            {label}
          </span>
        </span>
      </td>
      <td className="num py-1.5 pr-3 text-right" style={{ color: theme.text.primary }}>{formatINR(s.end_value, 0)}</td>
      <td className="num py-1.5 pr-3 text-right" style={{ color: theme.positive.base }}>{nPct(s.cagr_pct)}</td>
      <td className="num py-1.5 pr-3 text-right" style={{ color: theme.text.secondary }}>{nPct(s.volatility_pct)}</td>
      <td className="num py-1.5 pr-3 text-right" style={{ color: theme.negative.base }}>{nPct(s.max_drawdown_pct)}</td>
      <td className="num py-1.5 pr-3 text-right" style={{ color: theme.text.secondary }}>{nPct(s.consistency_pct, 1)}</td>
      <td className="num py-1.5 text-right" style={{ color: theme.text.muted }}>{sgn(s.worst_month_pct)}</td>
    </tr>
  )
}

/* ── Capture: the design claim, measured ───────────────────────────────────── */

function CaptureBars({ capture }) {
  const c = capture?.portfolio
  if (!c || c.upside_pct == null || c.downside_pct == null) return null
  const commodity = capture?.commodity_sleeve
  const rows = [
    { key: 'up', label: 'of the upside', pct: c.upside_pct, mine: c.up_mean_portfolio_pct,
      bench: c.up_mean_benchmark_pct, color: theme.positive.base },
    { key: 'down', label: 'of the downside', pct: c.downside_pct, mine: c.down_mean_portfolio_pct,
      bench: c.down_mean_benchmark_pct, color: theme.negative.base },
  ]
  const scale = Math.max(...rows.map((r) => Math.abs(r.pct)), 100)
  const signed = (v) => (v == null ? '—' : `${v >= 0 ? '+' : ''}${Number(v).toFixed(2)}%`)

  return (
    <div className="rounded-lg border px-3 py-2.5"
      style={{ borderColor: 'rgba(148,163,184,0.12)', background: 'rgba(255,255,255,0.015)' }}>
      <div className="label-xs">
        Capture vs NIFTY 50 · {c.n_up} up / {c.n_down} down months
      </div>
      {rows.map((r) => (
        <div key={r.key} className="mt-2 flex items-center gap-3">
          <span className="w-28 shrink-0 text-[0.7rem]" style={{ color: theme.text.muted }}>{r.label}</span>
          <div className="h-2 flex-1 overflow-hidden rounded" style={{ background: 'rgba(255,255,255,0.06)' }}>
            <div className="h-full rounded"
              style={{ width: `${Math.min((Math.abs(r.pct) / scale) * 100, 100).toFixed(1)}%`, background: r.color }} />
          </div>
          <span className="w-11 text-right val-sm tabular-nums" style={{ color: theme.text.primary }}>
            {Number(r.pct).toFixed(0)}%
          </span>
          <span className="hidden w-36 text-right text-[0.65rem] sm:block" style={{ color: theme.text.muted }}>
            {signed(r.mine)} vs {signed(r.bench)}
          </span>
        </div>
      ))}
      <div className="mt-2 text-[0.7rem] leading-relaxed" style={{ color: theme.text.muted }}>
        Risk-adjusted by design: the book takes part of the rise and far less of the fall.
        {commodity?.downside_pct != null && (
          <> The gold/silver sleeve captured{' '}
            <strong style={{ color: theme.text.primary }}>{Number(commodity.downside_pct).toFixed(0)}%</strong> of
            the downside — it <em>cushioned</em> the fall.
          </>
        )}
      </div>
    </div>
  )
}

export default function GrowthComparison({ growth, className = 'animate-fade-in' }) {
  const [showFunds, setShowFunds] = useState(false)

  const fundKeys = useMemo(
    () => (growth?.series || []).filter((k) => k.startsWith('fund:')),
    [growth],
  )

  if (!growth || !growth.monthly?.length) {
    return (
      <Panel title="Growth of ₹10,000" subtitle="Realised history — not a projection" className={className}>
        <EmptyState
          title="Comparison unavailable"
          reason="This recommendation has no constructed weights, or the funds lack a shared NAV history to compare."
        />
      </Panel>
    )
  }

  const labels = growth.labels || {}
  const stats = growth.stats || {}
  // Rendering order (stable). The HOVER CARD is sorted by value descending via the
  // Tooltip's itemSorter, so its rows read in the same top-to-bottom order as the
  // plotted lines — see lib/chartOrder.js.
  const storyKeys = ['portfolio', 'equity_sleeve', 'nifty', 'sixty_forty', 'commodity_sleeve']
    .filter((k) => stats[k])

  const port = stats.portfolio
  const nifty = stats.nifty
  const beatNifty = port && nifty && port.cagr_pct != null && nifty.cagr_pct != null
    && port.cagr_pct > nifty.cagr_pct
  const hedge = port && stats.equity_sleeve
    && port.max_drawdown_pct > stats.equity_sleeve.max_drawdown_pct

  return (
    <Panel
      title="Growth of ₹10,000"
      subtitle={`What this allocation would have become · ${growth.window_start} → ${growth.window_end}`}
      action={<Badge size="sm">{growth.window_months} months · realised</Badge>}
      className={className}
    >
      {/* The two claims, stated in one line each */}
      <div className="mb-3 grid grid-cols-1 gap-2 sm:grid-cols-2">
        <div className="rounded-lg border px-3 py-2"
          style={{ borderColor: 'rgba(92,214,138,0.20)', background: 'rgba(92,214,138,0.05)' }}>
          <div className="label-xs">Growth</div>
          <div className="text-[0.8rem] leading-relaxed" style={{ color: theme.text.secondary }}>
            ₹10,000 became <strong style={{ color: theme.positive.base }}>{formatINR(port?.end_value, 0)}</strong>
            {' '}({nPct(port?.cagr_pct)} a year)
            {beatNifty ? <> — ahead of NIFTY’s {formatINR(nifty.end_value, 0)} ({nPct(nifty.cagr_pct)})</> : null}.
          </div>
        </div>
        <div className="rounded-lg border px-3 py-2"
          style={{ borderColor: 'rgba(74,127,179,0.20)', background: 'rgba(74,127,179,0.05)' }}>
          <div className="label-xs">Downside protection</div>
          <div className="text-[0.8rem] leading-relaxed" style={{ color: theme.text.secondary }}>
            Worst fall <strong style={{ color: theme.accent.light }}>{nPct(port?.max_drawdown_pct)}</strong>
            {hedge ? <> vs <strong>{nPct(stats.equity_sleeve.max_drawdown_pct)}</strong> for the equity sleeve alone</> : null}
            {stats.commodity_sleeve ? ' — the gold/silver sleeve did the cushioning.' : ''}
          </div>
        </div>
      </div>

      <div role="img" aria-label="Line chart of the growth of ₹10,000 across the recommended allocation, NIFTY, a 60/40 equity/commodity book and the sleeves">
        <ResponsiveContainer width="100%" height={240}>
          <LineChart data={growth.monthly} margin={{ top: 6, right: 10, left: 0, bottom: 0 }}>
            <CartesianGrid strokeDasharray="3 3" stroke="rgba(148,163,184,0.08)" />
            <XAxis dataKey="date" tickLine={false} minTickGap={28} tick={{ fontSize: 10, fill: theme.text.muted }} />
            <YAxis
              tickLine={false} axisLine={false} width={64}
              tick={{ fontSize: 10, fill: theme.text.muted }}
              domain={['auto', 'auto']}
              tickFormatter={(v) => formatINR(v, 0)}
            />
            <Tooltip
              itemSorter={tooltipItemSorter}
              contentStyle={{ background: '#0B0B0B', border: '1px solid rgba(148,163,184,0.2)', borderRadius: 8, fontSize: 12 }}
              labelStyle={{ color: theme.text.secondary }}
              formatter={(value, key) => [formatINR(value, 0), labels[key] || key]}
            />
            {showFunds && fundKeys.map((k) => (
              <Line key={k} type="monotone" dataKey={k} stroke={FUND_COLOR} strokeWidth={0.9}
                dot={false} strokeOpacity={0.55} isAnimationActive={false} name={labels[k] || k} />
            ))}
            {storyKeys.map((k) => {
              const st = SERIES_STYLE[k] || {}
              return (
                <Line key={k} type="monotone" dataKey={k} stroke={st.color} strokeWidth={st.width}
                  strokeDasharray={st.dash || undefined} dot={false} isAnimationActive={false}
                  name={labels[k] || k} />
              )
            })}
          </LineChart>
        </ResponsiveContainer>
      </div>

      {/* Legend */}
      <div className="mt-2 flex flex-wrap gap-x-3 gap-y-1.5">
        {storyKeys.map((k) => (
          <span key={k} className="inline-flex items-center gap-1.5 text-[0.7rem]" style={{ color: theme.text.secondary }}>
            <span className="inline-block h-0.5 w-4 rounded" style={{ background: (SERIES_STYLE[k] || {}).color }} />
            {labels[k] || k}
          </span>
        ))}
        {fundKeys.length > 0 && (
          <button type="button" onClick={() => setShowFunds((v) => !v)}
            className="rounded-full px-2 py-0.5 text-[0.65rem] font-medium"
            style={{ background: showFunds ? theme.accent.bgSoft : 'rgba(148,163,184,0.10)', color: showFunds ? theme.accent.light : theme.text.secondary }}>
            {showFunds ? 'Hide' : 'Show'} the {fundKeys.length} funds
          </button>
        )}
      </div>

      {/* Numbers */}
      <div className="mt-4">
        <CaptureBars capture={growth.capture} />
      </div>

      <div className="mt-4 overflow-x-auto">
        <table className="w-full text-[0.75rem]">
          <thead>
            <tr style={{ color: theme.text.muted }}>
              <th className="pb-1 pr-3 text-left font-medium">Series</th>
              <th className="pb-1 pr-3 text-right font-medium">₹10,000 →</th>
              <th className="pb-1 pr-3 text-right font-medium">CAGR</th>
              <th className="pb-1 pr-3 text-right font-medium">Vol</th>
              <th className="pb-1 pr-3 text-right font-medium">Max fall</th>
              <th className="pb-1 pr-3 text-right font-medium">Up months</th>
              <th className="pb-1 text-right font-medium">Worst month</th>
            </tr>
          </thead>
          <tbody>
            <StatRow label={labels.portfolio} s={stats.portfolio} colour={SERIES_STYLE.portfolio.color} strong />
            <StatRow label={labels.nifty} s={stats.nifty} colour={SERIES_STYLE.nifty.color} />
            <StatRow label={labels.sixty_forty} s={stats.sixty_forty} colour={SERIES_STYLE.sixty_forty.color} />
            <StatRow label={labels.equity_sleeve} s={stats.equity_sleeve} colour={SERIES_STYLE.equity_sleeve.color} />
            <StatRow label={labels.commodity_sleeve} s={stats.commodity_sleeve} colour={SERIES_STYLE.commodity_sleeve.color} />
          </tbody>
        </table>
      </div>

      <div className="mt-3 text-[0.65rem] leading-relaxed" style={{ color: theme.text.muted }}>
        {growth.disclosure}
      </div>
    </Panel>
  )
}
