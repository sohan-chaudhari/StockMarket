import React, { useEffect, useState, useCallback } from 'react'
import {
  AreaChart, Area, BarChart, Bar,
  XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer,
} from 'recharts'
import usePaperTradingStore from '../../stores/paperTradingStore'
import { fetchPaperHistory, fetchPaperTrends, exportPaperTrades } from '../../services/paperTradingApi'

const pnlColor = (val) =>
  val > 0 ? '#5CD68A' : val < 0 ? '#E89191' : 'rgba(255,255,255,0.6)'

const fmt = (val, decimals = 2) =>
  val != null
    ? (val >= 0 ? '+' : '') + Number(val).toLocaleString('en-IN', { maximumFractionDigits: decimals })
    : '—'

const EXIT_COLORS = {
  TARGET_HIT:            '#5CD68A',
  SL_HIT:                '#E89191',
  HOLD_PROFIT_EXIT:      '#a78bfa',
  HOLD_TIMEOUT:          '#fb923c',
  PRE_EOD_TP_PROGRESS:   '#60a5fa',
  SIGNAL_FLIP:           '#e879f9',
  EXPIRY_DAY_AUTO_CLOSE: '#94a3b8',
  FRIDAY_EOD:            '#94a3b8',
  EOD_SQUARE_OFF:        '#94a3b8',
  MANUAL_CLOSE:          '#38bdf8',
  BREAKEVEN_HIT:         '#34d399',
  BLIND_CLOSE:           '#F59E0B',
  MAX_LOSS_EXIT:         '#E89191',
  TREND_EXHAUSTION_EXIT: '#fb923c',
  TRAILING_SL_HIT:       '#fbbf24',
}

function StatCard({ label, value, color = '#E2E8F0', sub }) {
  return (
    <div style={{
      background: 'rgba(255,255,255,0.03)', borderRadius: '10px', padding: '10px 12px',
      border: '1px solid rgba(255,255,255,0.06)',
    }}>
      <div style={{ fontSize: 'var(--type-micro)', color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.08em', marginBottom: '4px' }}>{label}</div>
      <div style={{ fontSize: 'var(--type-body)', fontWeight: 700, color }}>{value}</div>
      {sub && <div style={{ fontSize: 'var(--type-micro)', color: 'var(--text-muted)', marginTop: '2px' }}>{sub}</div>}
    </div>
  )
}

const PERIODS = ['daily', 'weekly', 'monthly']

function PnlTrendChart({ period }) {
  const [data, setData]   = useState([])
  const [loading, setLoading] = useState(false)

  const load = useCallback(async () => {
    setLoading(true)
    try {
      const rows = await fetchPaperTrends(period)
      // Build cumulative P&L series
      let cum = 0
      const series = rows.map(r => {
        cum += r.total_pnl
        return {
          label:     r.period_start.slice(0, 10),
          period_pnl: r.total_pnl,
          cum_pnl:   Math.round(cum),
          trades:    r.trades,
          wins:      r.wins,
        }
      })
      setData(series)
    } catch (e) {
      console.warn('Trends fetch failed:', e)
    } finally {
      setLoading(false)
    }
  }, [period])

  useEffect(() => { load() }, [load])

  if (loading) return (
    <div style={{ height: 140, display: 'flex', alignItems: 'center', justifyContent: 'center',
      color: 'var(--text-muted)', fontSize: 'var(--type-sm)' }}>Loading…</div>
  )
  if (!data.length) return (
    <div style={{ height: 100, display: 'flex', alignItems: 'center', justifyContent: 'center',
      color: 'var(--text-muted)', fontSize: 'var(--type-sm)' }}>No closed trades to chart</div>
  )

  const allPositive = data.every(d => d.cum_pnl >= 0)
  const lineColor   = allPositive ? '#5CD68A' : data[data.length - 1]?.cum_pnl >= 0 ? '#5CD68A' : '#E89191'

  const CustomTooltip = ({ active, payload, label }) => {
    if (!active || !payload?.length) return null
    const d = payload[0]?.payload
    return (
      <div style={{
        background: 'rgba(10,10,20,0.92)', border: '1px solid rgba(255,255,255,0.1)',
        borderRadius: '8px', padding: '8px 12px', fontSize: 'var(--type-label)',
      }}>
        <div style={{ color: 'var(--text-secondary)', marginBottom: '4px' }}>{label}</div>
        <div style={{ color: lineColor, fontWeight: 700 }}>Cumulative: ₹{d?.cum_pnl?.toLocaleString('en-IN')}</div>
        <div style={{ color: pnlColor(d?.period_pnl) }}>Period: ₹{d?.period_pnl?.toLocaleString('en-IN')}</div>
        <div style={{ color: 'var(--text-muted)' }}>{d?.wins}/{d?.trades} wins</div>
      </div>
    )
  }

  return (
    <div style={{ height: 150 }}>
      <ResponsiveContainer width="100%" height="100%">
        <AreaChart data={data} margin={{ top: 4, right: 4, left: 0, bottom: 0 }}>
          <defs>
            <linearGradient id="pnlGrad" x1="0" y1="0" x2="0" y2="1">
              <stop offset="5%"  stopColor={lineColor} stopOpacity={0.25} />
              <stop offset="95%" stopColor={lineColor} stopOpacity={0.02} />
            </linearGradient>
          </defs>
          <CartesianGrid strokeDasharray="3 3" stroke="rgba(255,255,255,0.05)" />
          <XAxis dataKey="label" tick={{ fill: '#8A9CB5', fontSize: 'var(--type-micro)' }} tickLine={false} axisLine={false} />
          <YAxis tick={{ fill: '#8A9CB5', fontSize: 'var(--type-micro)' }} tickLine={false} axisLine={false}
            tickFormatter={v => `₹${(v / 1000).toFixed(0)}k`} width={42} />
          <Tooltip content={<CustomTooltip />} />
          <Area type="monotone" dataKey="cum_pnl" stroke={lineColor} strokeWidth={2}
            fill="url(#pnlGrad)" dot={false} activeDot={{ r: 4, fill: lineColor }} />
        </AreaChart>
      </ResponsiveContainer>
    </div>
  )
}

export default function PaperTradingHistory() {
  const history       = usePaperTradingStore(s => s.history)
  const historyStats  = usePaperTradingStore(s => s.historyStats)
  const historyLoaded = usePaperTradingStore(s => s.historyLoaded)
  const setHistory    = usePaperTradingStore(s => s.setHistory)
  const [exporting, setExporting] = useState(false)
  const [chartPeriod, setChartPeriod] = useState('daily')

  useEffect(() => {
    if (!historyLoaded) {
      fetchPaperHistory().then(setHistory).catch(console.warn)
    }
  }, [historyLoaded, setHistory])

  const handleExport = async () => {
    setExporting(true)
    try {
      await exportPaperTrades()
    } catch (e) {
      console.warn('Export failed:', e)
    } finally {
      setExporting(false)
    }
  }

  const s = historyStats
  const exitBreakdown = s?.exit_reason_breakdown || {}

  const sharpeColor = (v) =>
    v == null ? 'rgba(255,255,255,0.6)' : v >= 1.5 ? '#5CD68A' : v >= 0.5 ? '#D69E2E' : '#E89191'

  return (
    <div style={{ fontFamily: 'var(--font-mono)' }}>

      {/* ── Primary stats ─────────────────────────────────────────────────── */}
      {s && (
        <>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(5, 1fr)', gap: '8px', marginBottom: '8px' }}>
            <StatCard label="Total Trades" value={s.count ?? s.total_trades ?? 0} />
            <StatCard
              label="Win Rate"
              value={`${s.win_rate ?? 0}%`}
              color={(s.win_rate ?? 0) >= 50 ? '#5CD68A' : '#E89191'}
              sub={`${s.win_count ?? 0}W / ${s.loss_count ?? 0}L`}
            />
            <StatCard
              label="All-Time Realised P&L"
              value={`₹${fmt(s.total_pnl)}`}
              color={pnlColor(s.total_pnl)}
            />
            <StatCard
              label="Profit Factor"
              value={s.profit_factor != null ? `${s.profit_factor}×` : '—'}
              color={s.profit_factor >= 1.5 ? '#5CD68A' : s.profit_factor >= 1 ? '#D69E2E' : '#E89191'}
              sub="gross profit ÷ gross loss"
            />
            <StatCard
              label="Sharpe Ratio"
              value={s.sharpe_ratio != null ? s.sharpe_ratio.toFixed(2) : '—'}
              color={sharpeColor(s.sharpe_ratio)}
              sub="annualised (252d)"
            />
          </div>

          {/* ── Secondary stats ─────────────────────────────────────────────── */}
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: '8px', marginBottom: '8px' }}>
            <StatCard label="Best Trade" value={s.best_trade_pnl != null ? `₹${fmt(s.best_trade_pnl)}` : '—'} color="#5CD68A" />
            <StatCard label="Worst Trade" value={s.worst_trade_pnl != null ? `₹${fmt(s.worst_trade_pnl)}` : '—'} color="#E89191" />
            <StatCard
              label="Max Streaks"
              value={`${s.max_consecutive_wins ?? 0}W / ${s.max_consecutive_losses ?? 0}L`}
              color="#a78bfa"
            />
            <StatCard
              label="Avg Hold Time"
              value={s.avg_hold_minutes != null ? `${s.avg_hold_minutes}m` : '—'}
              color="rgba(255,255,255,0.7)"
            />
          </div>

          {/* ── Algo vs Manual + Exit reasons ─────────────────────────────── */}
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '8px', marginBottom: '12px' }}>
            <div style={{
              background: 'rgba(255,255,255,0.03)', borderRadius: '10px', padding: '10px 12px',
              border: '1px solid rgba(255,255,255,0.06)',
            }}>
              <div style={{ fontSize: 'var(--type-micro)', color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.08em', marginBottom: '8px' }}>Algo vs Manual</div>
              <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 'var(--type-sm)' }}>
                <div>
                  <span style={{ color: '#60a5fa', fontWeight: 700 }}>ALGO</span>
                  <span style={{ color: 'var(--text-muted)', marginLeft: '5px' }}>{s.algo_count ?? 0} trades</span>
                  <div style={{ color: pnlColor(s.algo_pnl), fontWeight: 700, marginTop: '2px' }}>₹{fmt(s.algo_pnl ?? 0)}</div>
                </div>
                <div style={{ textAlign: 'right' }}>
                  <span style={{ color: '#fb923c', fontWeight: 700 }}>MANUAL</span>
                  <span style={{ color: 'var(--text-muted)', marginLeft: '5px' }}>{s.manual_count ?? 0} trades</span>
                  <div style={{ color: pnlColor(s.manual_pnl), fontWeight: 700, marginTop: '2px' }}>₹{fmt(s.manual_pnl ?? 0)}</div>
                </div>
              </div>
            </div>

            <div style={{
              background: 'rgba(255,255,255,0.03)', borderRadius: '10px', padding: '10px 12px',
              border: '1px solid rgba(255,255,255,0.06)',
            }}>
              <div style={{ fontSize: 'var(--type-micro)', color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.08em', marginBottom: '6px' }}>Exit Reasons</div>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: '4px' }}>
                {Object.entries(exitBreakdown).map(([reason, cnt]) => (
                  <span key={reason} style={{
                    fontSize: 'var(--type-micro)', padding: '2px 6px', borderRadius: '4px',
                    background: 'rgba(255,255,255,0.05)',
                    color: EXIT_COLORS[reason] || 'rgba(255,255,255,0.5)',
                    border: `1px solid ${EXIT_COLORS[reason] || 'rgba(255,255,255,0.1)'}40`,
                    fontWeight: 600,
                  }}>
                    {reason.replace(/_/g, ' ')} {cnt}
                  </span>
                ))}
                {Object.keys(exitBreakdown).length === 0 && (
                  <span style={{ color: 'var(--text-muted)', fontSize: 'var(--type-label)' }}>No closed trades</span>
                )}
              </div>
            </div>
          </div>

          {/* ── P&L Trend Chart ────────────────────────────────────────────── */}
          <div style={{
            background: 'rgba(255,255,255,0.02)', border: '1px solid rgba(255,255,255,0.07)',
            borderRadius: '10px', padding: '12px 14px', marginBottom: '12px',
          }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '10px' }}>
              <div style={{ fontSize: 'var(--type-micro)', color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.08em' }}>
                Cumulative P&L Trend
              </div>
              <div style={{ display: 'flex', gap: '4px' }}>
                {PERIODS.map(p => (
                  <button
                    key={p}
                    onClick={() => setChartPeriod(p)}
                    style={{
                      padding: '3px 8px', borderRadius: '5px', fontSize: 'var(--type-micro)', fontWeight: 600,
                      cursor: 'pointer', fontFamily: 'var(--font-mono)',
                      background: chartPeriod === p ? 'rgba(96,165,250,0.2)' : 'rgba(255,255,255,0.04)',
                      border: `1px solid ${chartPeriod === p ? 'rgba(96,165,250,0.4)' : 'rgba(255,255,255,0.08)'}`,
                      color: chartPeriod === p ? '#60a5fa' : 'var(--text-muted)',
                    }}
                  >
                    {p.charAt(0).toUpperCase() + p.slice(1)}
                  </button>
                ))}
              </div>
            </div>
            <PnlTrendChart period={chartPeriod} />
          </div>
        </>
      )}

      {/* ── Export button ──────────────────────────────────────────────────── */}
      <div style={{ display: 'flex', justifyContent: 'flex-end', marginBottom: '10px' }}>
        <button
          onClick={handleExport}
          disabled={exporting || !history.length}
          style={{
            padding: '5px 14px', borderRadius: '6px', fontSize: 'var(--type-label)', fontWeight: 600,
            background: exporting ? 'rgba(255,255,255,0.04)' : 'rgba(96,165,250,0.1)',
            color: exporting ? 'rgba(255,255,255,0.3)' : '#60a5fa',
            border: '1px solid rgba(96,165,250,0.2)',
            cursor: exporting ? 'not-allowed' : 'pointer',
          }}
        >
          {exporting ? 'Exporting…' : '↓ Export CSV'}
        </button>
      </div>

      {/* ── Trade table ────────────────────────────────────────────────────── */}
      {history.length > 0 ? (
        <div style={{ overflowX: 'auto' }}>
          <div style={{
            display: 'grid',
            gridTemplateColumns: '1.4fr 0.5fr 0.65fr 0.65fr 0.65fr 0.6fr 0.7fr 0.9fr',
            gap: '6px', padding: '0 0 8px',
            borderBottom: '1px solid rgba(255,255,255,0.08)',
            fontSize: 'var(--type-micro)', color: 'var(--text-muted)',
            textTransform: 'uppercase', letterSpacing: '0.06em',
          }}>
            <div>Position</div><div>Src</div><div>Entry</div><div>Exit</div>
            <div>P&L</div><div>P&L%</div><div>Exit By</div><div>Closed</div>
          </div>

          {history.map(trade => {
            const qty = trade.quantity ?? ((trade.lots || 0) * (trade.lot_size || 50))
            const investment = trade.cost_basis ?? (trade.entry_price * qty)
            const investStr = investment >= 100000
              ? `₹${(investment / 100000).toFixed(2)}L`
              : `₹${Math.round(investment).toLocaleString('en-IN')}`
            const openTime = trade.entry_at
              ? new Date(trade.entry_at).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', hour12: false, timeZone: 'Asia/Kolkata' })
              : null
            const closeTime = trade.exit_at
              ? new Date(trade.exit_at).toLocaleString('en-IN', { dateStyle: 'short', timeStyle: 'short', timeZone: 'Asia/Kolkata' })
              : '—'
            // hold duration in minutes
            const holdMins = trade.entry_at && trade.exit_at
              ? Math.round((new Date(trade.exit_at) - new Date(trade.entry_at)) / 60000)
              : null
            return (
              <div key={trade.id} style={{
                display: 'grid',
                gridTemplateColumns: '1.4fr 0.5fr 0.65fr 0.65fr 0.65fr 0.6fr 0.7fr 0.9fr',
                gap: '6px', alignItems: 'center', padding: '9px 0',
                borderBottom: '1px solid rgba(255,255,255,0.04)', fontSize: 'var(--type-sm)',
              }}>
                <div>
                  <div style={{ fontWeight: 600, color: '#E2E8F0', fontSize: 'var(--type-sm)', display: 'flex', alignItems: 'center', gap: '5px' }}>
                    {trade.symbol}{' '}
                    <span style={{ color: (trade.option_type || trade.optiontype) === 'CE' ? '#5CD68A' : '#E89191' }}>
                      {trade.strike}{trade.option_type || trade.optiontype}
                    </span>
                    {trade.trailing_active && (
                      <span style={{
                        fontSize: 'var(--type-micro)', fontWeight: 700, padding: '1px 4px', borderRadius: '3px',
                        background: 'rgba(214,158,46,0.15)', color: '#D69E2E', letterSpacing: '0.04em',
                      }}>TSL</span>
                    )}
                  </div>
                  <div style={{ color: 'var(--text-muted)', fontSize: 'var(--type-micro)' }}>
                    {trade.expiry} · {trade.lots}L · {qty} qty · {investStr}
                  </div>
                  {openTime && (
                    <div style={{ color: 'var(--text-muted)', fontSize: 'var(--type-micro)', marginTop: '1px' }}>
                      In {openTime}{holdMins != null ? ` · held ${holdMins}m` : ''}
                    </div>
                  )}
                </div>
                <div>
                  <span style={{
                    fontSize: 'var(--type-micro)', padding: '2px 5px', borderRadius: '3px', fontWeight: 700,
                    background: trade.order_source === 'ALGO' ? 'rgba(96,165,250,0.15)' : 'rgba(251,146,60,0.15)',
                    color: trade.order_source === 'ALGO' ? '#60a5fa' : '#fb923c',
                  }}>
                    {trade.order_source}
                  </span>
                </div>
                <div style={{ color: 'var(--text-primary-alt)' }}>₹{trade.entry_price}</div>
                <div style={{ color: 'var(--text-primary-alt)' }}>₹{trade.exit_price}</div>
                <div style={{ color: pnlColor(trade.pnl), fontWeight: 600 }}>₹{fmt(trade.pnl)}</div>
                <div style={{ color: pnlColor(trade.pnl_pct), fontWeight: 600 }}>{fmt(trade.pnl_pct, 1)}%</div>
                <div style={{ color: EXIT_COLORS[trade.exit_reason] || 'rgba(255,255,255,0.35)', fontSize: 'var(--type-micro)', fontWeight: 600 }}>
                  {(trade.exit_reason || '').replace(/_/g, ' ')}
                </div>
                <div style={{ color: 'var(--text-muted)', fontSize: 'var(--type-micro)' }}>{closeTime}</div>
              </div>
            )
          })}
        </div>
      ) : (
        <div style={{ textAlign: 'center', padding: '32px 0', color: 'var(--text-muted)', fontSize: 'var(--type-sm)' }}>
          No closed trades yet
        </div>
      )}
    </div>
  )
}
