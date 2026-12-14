/**
 * ExecStatusPanel — shows WHY auto-execution is active or blocked.
 * Polls /api/paper/exec-status every 5s. Renders live countdown timers for
 * cooldown gates so users are never silently confused about why trades aren't executing.
 */
import { useState, useEffect, useRef } from 'react'
import { fetchExecStatus, resetPeakBalance } from '../../services/paperTradingApi'
import ConfirmModal from '../../components/ui/ConfirmModal'

// ── Status theme ────────────────────────────────────────────────────────────

const STATUS_THEME = {
  ACTIVE:        { color: '#5CD68A', border: 'rgba(92,214,138,0.25)',  badge: '● ACTIVE' },
  BLOCKED:       { color: '#F59E0B', border: 'rgba(245,158,11,0.3)',  badge: '⊘ BLOCKED' },
  AUTO_EXEC_OFF: { color: 'var(--text-muted)', border: 'rgba(255,255,255,0.1)', badge: '○ PAUSED' },
  SYSTEM_OFF:    { color: '#E89191', border: 'rgba(232,145,145,0.3)', badge: '✕ OFFLINE' },
  NO_ACCESS:     { color: '#E89191', border: 'rgba(232,145,145,0.3)', badge: '✕ NO ACCESS' },
}

const BLOCK_ICONS = {
  REVENGE_COOLDOWN:        '⏱',
  DAILY_TARGET_REACHED:    '🎯',
  DAILY_LOSS_LIMIT:        '⛔',
  MAX_DRAWDOWN:            '📉',
  TREND_EXHAUSTION:        '🔥',
  SYSTEM_DISABLED:         '🔧',
  NO_BETA_ACCESS:          '🔑',
  PER_TRADE_LOSS_COOLDOWN: '💸',
}

const BLOCK_COLOR = {
  REVENGE_COOLDOWN:        '#F59E0B',
  DAILY_TARGET_REACHED:    '#5CD68A',
  DAILY_LOSS_LIMIT:        '#E89191',
  MAX_DRAWDOWN:            '#E89191',
  TREND_EXHAUSTION:        '#F59E0B',
  SYSTEM_DISABLED:         '#E89191',
  NO_BETA_ACCESS:          '#A78BFA',
  PER_TRADE_LOSS_COOLDOWN: '#F59E0B',
}

// ── Countdown timer (self-ticking from initial seconds) ─────────────────────

function CountdownTimer({ seconds }) {
  const [rem, setRem] = useState(seconds)

  useEffect(() => {
    setRem(seconds)
    if (seconds <= 0) return
    const t = setInterval(() => setRem(r => Math.max(0, r - 1)), 1000)
    return () => clearInterval(t)
  }, [seconds])

  if (rem <= 0) return <span style={{ color: '#5CD68A', fontWeight: 600 }}>clearing…</span>
  const h = Math.floor(rem / 3600)
  const m = Math.floor((rem % 3600) / 60)
  const s = rem % 60
  const label = h > 0
    ? `${h}h ${m}m ${s}s`
    : m > 0 ? `${m}m ${s}s` : `${s}s`
  return <span style={{ color: '#F59E0B', fontWeight: 700 }}>{label}</span>
}

// ── Main component ───────────────────────────────────────────────────────────

export function ExecStatusPanel() {
  const [status, setStatus] = useState(null)
  const [error, setError] = useState(false)
  const [resetting, setResetting] = useState(false)
  const [showResetModal, setShowResetModal] = useState(false)
  const timerRef = useRef(null)

  const load = async () => {
    try {
      const data = await fetchExecStatus()
      setStatus(data)
      setError(false)
    } catch {
      setError(true)
    }
  }

  useEffect(() => {
    load()
    timerRef.current = setInterval(load, 5000)
    return () => clearInterval(timerRef.current)
  }, [])

  if (error || !status) {
    // 2026-11-02: return a small warning row instead of null. This panel
    // answers "why am I not trading" — hiding it exactly when its endpoint is
    // failing is the worst possible behaviour.
    return (
      <div className="glass-panel panel panel--compact" role="status"
           style={{ fontSize: 'var(--type-label)', color: 'var(--color-warning)' }}>
        ⚠ Execution status unavailable{error ? ` — ${error}` : ''}. Auto-execution state is unknown.
      </div>
    )
  }

  const theme = STATUS_THEME[status.overall_status] || STATUS_THEME.BLOCKED
  const activeBlocks = (status.blocks || []).filter(b => b.active)
  const isActive = status.overall_status === 'ACTIVE'
  const isOff    = status.overall_status === 'AUTO_EXEC_OFF'

  const doReset = async () => {
    try {
      setResetting(true)
      setShowResetModal(false)
      await resetPeakBalance()
      await load()
    } finally {
      setResetting(false)
    }
  }

  return (
    <>
    <ConfirmModal
      open={showResetModal}
      title="Reset Drawdown Baseline"
      message="Re-anchor the drawdown gate to your current balance, unblocking auto-execution."
      detail="Only do this if you consciously accept the current losses and want to restart the drawdown clock. This cannot be undone."
      confirmLabel="Reset Baseline"
      confirmDanger
      loading={resetting}
      onConfirm={doReset}
      onCancel={() => setShowResetModal(false)}
    />
    <div style={{
      fontFamily: 'var(--font-mono)',
      background: 'rgba(0,0,0,0.22)',
      border: `1px solid ${theme.border}`,
      borderRadius: 8,
      padding: '11px 13px',
      marginBottom: 14,
    }}>
      {/* ── Header row ── */}
      <div style={{
        display: 'flex', alignItems: 'center',
        justifyContent: 'space-between', marginBottom: activeBlocks.length ? 10 : 0,
      }}>
        <span style={{
          fontSize: 10, letterSpacing: '0.1em',
          color: 'var(--text-muted)', textTransform: 'uppercase',
        }}>
          Auto Execution
        </span>
        <span style={{ fontSize: 11, fontWeight: 700, color: theme.color, letterSpacing: '0.06em' }}>
          {theme.badge}
        </span>
      </div>

      {/* ── ACTIVE state: one-liner ── */}
      {isActive && (
        <div style={{ fontSize: 10, color: 'var(--text-muted)', lineHeight: 1.5 }}>
          All gates clear — watching for signals
          {status.disabled_symbols?.length > 0 && (
            <span style={{ color: 'var(--text-muted)' }}>
              {' '}({status.disabled_symbols.join(', ')} execution disabled)
            </span>
          )}
        </div>
      )}

      {/* ── AUTO_EXEC_OFF state ── */}
      {isOff && (
        <div style={{ fontSize: 10, color: 'var(--text-muted)', marginTop: 3 }}>
          Enable "Auto Execution" toggle below to start receiving ALGO trades
        </div>
      )}

      {/* ── Active blocks ── */}
      {activeBlocks.length > 0 && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          {activeBlocks.map((block, i) => {
            const bColor = BLOCK_COLOR[block.type] || '#F59E0B'
            return (
              <div key={i} style={{
                display: 'flex', alignItems: 'flex-start', gap: 8,
                background: 'rgba(0,0,0,0.2)',
                borderLeft: `2px solid ${bColor}`,
                borderRadius: '0 5px 5px 0',
                padding: '7px 10px',
              }}>
                <span style={{ fontSize: 13, flexShrink: 0, marginTop: 1 }}>
                  {BLOCK_ICONS[block.type] || '⊘'}
                </span>
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ fontSize: 11, fontWeight: 600, color: bColor, marginBottom: 2 }}>
                    {block.label}
                  </div>
                  <div style={{ fontSize: 10, color: 'var(--text-muted)', lineHeight: 1.45 }}>
                    {block.reason}
                  </div>
                  {block.seconds_remaining != null && block.seconds_remaining > 0 && (
                    <div style={{ fontSize: 10, color: 'var(--text-muted)', marginTop: 4 }}>
                      Clears in: <CountdownTimer seconds={block.seconds_remaining} />
                    </div>
                  )}
                  {block.type === 'MAX_DRAWDOWN' && (
                    <button
                      disabled={resetting}
                      onClick={() => setShowResetModal(true)}
                      style={{
                        marginTop: 7,
                        padding: '3px 10px',
                        fontSize: 10,
                        fontFamily: 'var(--font-mono)',
                        fontWeight: 600,
                        background: 'rgba(232,145,145,0.12)',
                        border: '1px solid rgba(232,145,145,0.35)',
                        borderRadius: 4,
                        color: '#E89191',
                        cursor: resetting ? 'not-allowed' : 'pointer',
                        opacity: resetting ? 0.6 : 1,
                        letterSpacing: '0.04em',
                      }}
                    >
                      {resetting ? 'Resetting…' : 'Reset Baseline'}
                    </button>
                  )}
                </div>
              </div>
            )
          })}
        </div>
      )}

      {/* ── Today stats (only when something is happening) ── */}
      {status.today_stats && (status.today_stats.trades > 0 || status.today_stats.drawdown_pct > 0) && (
        <div style={{
          display: 'flex', gap: 14, marginTop: 10,
          paddingTop: 8, borderTop: '1px solid rgba(255,255,255,0.07)',
          flexWrap: 'wrap',
        }}>
          {[
            { label: 'Today P&L', value: `₹${status.today_stats.pnl >= 0 ? '+' : ''}${Math.round(status.today_stats.pnl).toLocaleString('en-IN')}`, color: status.today_stats.pnl >= 0 ? 'var(--signal-bullish)' : 'var(--signal-bearish)' },
            { label: 'Trades', value: status.today_stats.trades, color: 'var(--text-secondary)' },
            { label: 'Drawdown', value: `${status.today_stats.drawdown_pct.toFixed(1)}%`, color: status.today_stats.drawdown_pct > 5 ? '#E89191' : 'var(--text-muted)' },
          ].map(({ label, value, color }) => (
            <div key={label} style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
              <span style={{ fontSize: 'var(--type-micro)', color: 'var(--text-muted)', letterSpacing: '0.07em' }}>{label.toUpperCase()}</span>
              <span style={{ fontSize: 11, fontWeight: 600, color }}>{value}</span>
            </div>
          ))}
        </div>
      )}
    </div>
    </>
  )
}
