import React, { useState } from 'react'
import { X, Edit3, Trash2, FileText } from 'lucide-react'
import ConfirmModal from '../../components/ui/ConfirmModal'
import usePaperTradingStore from '../../stores/paperTradingStore'
import { cancelOrder, modifyOrder, closePaperPosition, fetchOrderTrace } from '../../services/paperTradingApi'

const STATUS_META = {
  'open pending': { label: 'PENDING', bg: 'rgba(201,180,115,0.12)', color: 'var(--color-warning)', dot: 'var(--color-warning)' },
  'open':         { label: 'OPEN',    bg: 'rgba(92,214,138,0.1)',  color: '#5CD68A', dot: '#5CD68A' },
  'complete':     { label: 'CLOSED',  bg: 'rgba(255,255,255,0.05)', color: 'var(--text-muted)', dot: '#6b7280' },
  'cancelled':    { label: 'CANCELLED', bg: 'rgba(232,145,145,0.07)', color: '#E89191', dot: '#E89191' },
}

const SOURCE_META = {
  ALGO:   { label: 'ALGO',   bg: 'rgba(74,127,179,0.15)', color: 'var(--color-accent-blue)' },
  MANUAL: { label: 'MANUAL', bg: 'rgba(255,255,255,0.06)', color: 'var(--text-secondary)' },
}

const pnlColor = (val) => val > 0 ? '#5CD68A' : val < 0 ? '#E89191' : 'rgba(255,255,255,0.5)'
const fmt = (v) => v != null ? (v >= 0 ? '+' : '') + Number(v).toFixed(2) : '—'
const fmtRs = (v) => v != null ? (v >= 0 ? '+₹' : '-₹') + Math.abs(v).toLocaleString('en-IN', { maximumFractionDigits: 0 }) : '—'

// ─────────────────────────────────────────────────────────────────────────────
// Inline modify form
// ─────────────────────────────────────────────────────────────────────────────
function ModifyForm({ order, onDone }) {
  const [tp, setTp] = useState(String(order.target_price || ''))
  const [sl, setSl] = useState(String(order.stoploss || ''))
  const [saving, setSaving] = useState(false)
  const [err, setErr] = useState('')
  const updateOrderInBook = usePaperTradingStore(s => s.updateOrderInBook)

  const handleSave = async () => {
    setErr('')
    const updates = {}
    if (tp) updates.target_price = parseFloat(tp)
    if (sl) updates.stoploss = parseFloat(sl)
    if (!Object.keys(updates).length) { onDone(); return }
    setSaving(true)
    try {
      await modifyOrder(order.id, updates)
      updateOrderInBook(order.id, updates)
      onDone()
    } catch (e) {
      setErr(e.message)
    } finally {
      setSaving(false)
    }
  }

  const inp = {
    background: 'rgba(255,255,255,0.06)', border: '1px solid rgba(255,255,255,0.12)',
    borderRadius: '6px', color: '#E2E8F0', padding: '5px 8px', fontSize: 'var(--type-sm)',
    width: '80px', outline: 'none', fontFamily: 'var(--font-mono)',
  }

  return (
    <div style={{ display: 'flex', gap: '8px', alignItems: 'center', padding: '6px 0' }}>
      <div style={{ fontSize: 'var(--type-label)', color: 'var(--text-muted)' }}>TP</div>
      <input style={inp} value={tp} onChange={e => setTp(e.target.value)} placeholder={String(order.target_price || '')} />
      <div style={{ fontSize: 'var(--type-label)', color: 'var(--text-muted)' }}>SL</div>
      <input style={inp} value={sl} onChange={e => setSl(e.target.value)} placeholder={String(order.stoploss || '')} />
      {err && <span style={{ color: '#E89191', fontSize: 'var(--type-label)' }}>{err}</span>}
      <button onClick={handleSave} disabled={saving} style={{
        padding: '4px 10px', borderRadius: '6px', fontSize: 'var(--type-label)', fontWeight: 600,
        cursor: saving ? 'not-allowed' : 'pointer', fontFamily: 'var(--font-mono)',
        background: 'rgba(92,214,138,0.12)', border: '1px solid rgba(92,214,138,0.3)', color: '#5CD68A',
      }}>{saving ? '…' : 'Save'}</button>
      <button onClick={onDone} style={{
        padding: '4px 8px', borderRadius: '6px', fontSize: 'var(--type-label)',
        cursor: 'pointer', fontFamily: 'var(--font-mono)',
        background: 'none', border: '1px solid rgba(255,255,255,0.1)', color: 'var(--text-muted)',
      }}>×</button>
    </div>
  )
}

// ─────────────────────────────────────────────────────────────────────────────
// Single order row
// ─────────────────────────────────────────────────────────────────────────────
function OrderRow({ order, onRefresh }) {
  const [modifying, setModifying] = useState(false)
  const [acting, setActing] = useState(false)
  const [confirmModal, setConfirmModal] = useState(null) // { type: 'cancel'|'close' }
  // 2026-11-04 (P7): order trace drawer
  const [trace, setTrace] = useState(null)
  const [traceLoading, setTraceLoading] = useState(false)
  const openTrace = async () => {
    setTraceLoading(true)
    try { setTrace(await fetchOrderTrace(order.id)) }
    catch (e) { setTrace({ error: e.message }) }
    finally { setTraceLoading(false) }
  }
  const removeOrderFromBook = usePaperTradingStore(s => s.removeOrderFromBook)
  const updateOrderInBook = usePaperTradingStore(s => s.updateOrderInBook)

  const status = order.status || 'open pending'
  const sm = STATUS_META[status] || STATUS_META['open pending']
  const src = SOURCE_META[order.order_source] || SOURCE_META['MANUAL']
  const isPending = status === 'open pending'
  const isOpen = status === 'open'

  const doCancel = async () => {
    setConfirmModal(null)
    setActing(true)
    try {
      await cancelOrder(order.id)
      updateOrderInBook(order.id, { status: 'cancelled', orderstatus: 'cancelled' })
    } catch (e) {
      alert(e.message)
    } finally {
      setActing(false)
    }
  }

  const doClose = async () => {
    setConfirmModal(null)
    setActing(true)
    try {
      await closePaperPosition(order.id)
      onRefresh()
    } catch (e) {
      alert(e.message)
    } finally {
      setActing(false)
    }
  }

  const fill = order.fill_price || order.averageprice || 0
  const qty = order.quantity ?? ((order.lots || 0) * (order.lotsize || 50))
  const investment = order.cost_basis ?? (fill * qty)
  const investStr = investment >= 100000
    ? `₹${(investment / 100000).toFixed(2)}L`
    : `₹${Math.round(investment).toLocaleString('en-IN')}`
  const openTimeStr = order.filled_at
    ? new Date(order.filled_at).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', hour12: false })
    : null
  const currentPnl = isOpen ? (order.pnl ?? null) : (order.pnl ?? null)
  const currentPnlPct = isOpen ? (order.pnl_pct ?? null) : (order.pnl_pct ?? null)

  return (
    <div>
      <ConfirmModal
        open={confirmModal?.type === 'cancel'}
        title="Cancel Order"
        message={`Cancel pending order for ${order.symbol} ${order.strike}${order.optiontype}?`}
        confirmLabel="Cancel Order"
        confirmDanger
        loading={acting}
        onConfirm={doCancel}
        onCancel={() => setConfirmModal(null)}
      />
      <ConfirmModal
        open={confirmModal?.type === 'close'}
        title="Close Position"
        message={`Close ${order.symbol} ${order.strike}${order.optiontype} at the current market price?`}
        detail="This will exit the position immediately using the live LTP."
        confirmLabel="Close Position"
        confirmDanger
        loading={acting}
        onConfirm={doClose}
        onCancel={() => setConfirmModal(null)}
      />
      <div style={{
        display: 'grid',
        gridTemplateColumns: '1.4fr 0.6fr 0.7fr 0.7fr 0.7fr 0.7fr 0.8fr 0.8fr auto',
        gap: '6px', alignItems: 'center', padding: '9px 0',
        borderBottom: '1px solid rgba(255,255,255,0.04)', fontSize: 'var(--type-sm)',
      }}>
        {/* Position label */}
        <div>
          <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
            <span style={{ fontWeight: 700, color: '#E2E8F0', fontSize: 'var(--type-sm)' }}>
              {order.symbol}{' '}
              <span style={{ color: order.optiontype === 'CE' ? 'var(--instrument-call)' : 'var(--instrument-put)' }}>
                {order.strike}{order.optiontype}
              </span>
            </span>
            <span style={{
              fontSize: 'var(--type-micro)', fontWeight: 700, padding: '1px 5px', borderRadius: '4px',
              background: src.bg, color: src.color, letterSpacing: '0.05em',
            }}>{src.label}</span>
          </div>
          <div style={{ color: 'var(--text-muted)', fontSize: 'var(--type-micro)', marginTop: '2px' }}>
            {order.expiry} · {order.lots}L · {qty} qty
            {order.signal_direction && (
              <span style={{ marginLeft: '6px', color: 'var(--text-muted)' }}>
                {order.signal_direction}
              </span>
            )}
          </div>
          <div style={{ color: 'var(--text-muted)', fontSize: 'var(--type-micro)', marginTop: '1px' }}>
            {investStr}
            {openTimeStr && <span style={{ marginLeft: '6px' }}>· In {openTimeStr}</span>}
          </div>
        </div>

        {/* Status badge */}
        <div>
          <span style={{
            fontSize: 'var(--type-micro)', fontWeight: 700, padding: '2px 6px', borderRadius: '4px',
            background: sm.bg, color: sm.color, letterSpacing: '0.04em',
            display: 'inline-flex', alignItems: 'center', gap: '4px',
          }}>
            <span style={{
              width: '5px', height: '5px', borderRadius: '50%', background: sm.dot, display: 'inline-block',
            }} />
            {sm.label}
          </span>
        </div>

        {/* Entry */}
        <div style={{ color: 'var(--text-primary-alt)' }}>{fill > 0 ? `₹${Number(fill).toFixed(2)}` : '—'}</div>

        {/* Current / Exit */}
        <div style={{ color: isOpen ? 'rgba(255,255,255,0.9)' : 'var(--text-muted)' }}>
          {isOpen
            ? (order.current_price != null ? `₹${Number(order.current_price).toFixed(2)}` : 'N/A')
            : (order.exit_price ? `₹${Number(order.exit_price).toFixed(2)}` : '—')}
        </div>

        {/* TP */}
        <div style={{ color: 'rgba(92,214,138,0.7)', fontSize: 'var(--type-label)' }}>
          {order.target_price > 0 ? `₹${Number(order.target_price).toFixed(0)}` : '—'}
        </div>

        {/* SL / TSL */}
        <div style={{ fontSize: 'var(--type-label)' }}>
          {order.stoploss > 0 ? (
            <>
              {order.trailing_active && (
                <span style={{
                  fontSize: 'var(--type-micro)', fontWeight: 700, padding: '1px 4px', borderRadius: '3px',
                  background: 'rgba(201,180,115,0.15)', color: 'var(--color-warning)',
                  marginRight: '3px', letterSpacing: '0.04em',
                }}>TSL</span>
              )}
              <span style={{ color: order.trailing_active ? 'var(--color-warning)' : 'rgba(232,145,145,0.7)' }}>
                ₹{Number(order.stoploss).toFixed(0)}
              </span>
            </>
          ) : '—'}
        </div>

        {/* P&L % */}
        <div style={{ color: pnlColor(currentPnlPct), fontWeight: 600 }}>
          {currentPnlPct != null ? `${fmt(currentPnlPct)}%` : '—'}
        </div>

        {/* P&L ₹ */}
        <div style={{ color: pnlColor(currentPnl), fontWeight: 600, fontSize: 'var(--type-label)' }}>
          {currentPnl != null ? fmtRs(currentPnl) : (order.exit_reason || '—')}
        </div>

        {/* Actions */}
        <div style={{ display: 'flex', gap: '4px' }}>
          <button
            onClick={openTrace} disabled={traceLoading}
            title="Trace this trade (signal → fill → TP/SL changes → exit)"
            style={{
              background: 'rgba(123,168,208,0.08)', border: '1px solid rgba(123,168,208,0.2)',
              borderRadius: '5px', color: 'var(--color-accent-blue)', cursor: traceLoading ? 'wait' : 'pointer',
              padding: '4px 5px', display: 'flex', alignItems: 'center',
            }}
          ><FileText size={11} /></button>
          {(isPending || isOpen) && (
            <button
              onClick={() => setModifying(v => !v)}
              title="Modify TP/SL"
              style={{
                background: 'rgba(255,255,255,0.05)', border: '1px solid rgba(255,255,255,0.1)',
                borderRadius: '5px', color: 'var(--text-secondary)', cursor: 'pointer',
                padding: '4px 5px', display: 'flex', alignItems: 'center',
              }}
            ><Edit3 size={11} /></button>
          )}
          {isPending && (
            <button
              onClick={() => setConfirmModal({ type: 'cancel' })} disabled={acting}
              title="Cancel order"
              style={{
                background: 'rgba(232,145,145,0.08)', border: '1px solid rgba(232,145,145,0.2)',
                borderRadius: '5px', color: '#E89191', cursor: acting ? 'not-allowed' : 'pointer',
                padding: '4px 5px', display: 'flex', alignItems: 'center',
              }}
            ><Trash2 size={11} /></button>
          )}
          {isOpen && (
            <button
              onClick={() => setConfirmModal({ type: 'close' })} disabled={acting}
              title="Close position now"
              style={{
                background: 'rgba(232,145,145,0.08)', border: '1px solid rgba(232,145,145,0.2)',
                borderRadius: '5px', color: '#E89191', cursor: acting ? 'not-allowed' : 'pointer',
                padding: '4px 5px', display: 'flex', alignItems: 'center',
              }}
            ><X size={11} /></button>
          )}
        </div>
      </div>

      {modifying && (
        <div style={{ paddingLeft: '8px', paddingBottom: '4px' }}>
          <ModifyForm order={order} onDone={() => setModifying(false)} />
        </div>
      )}

      {trace && (
        <div style={{
          marginTop: '6px', padding: '8px', borderRadius: '6px',
          background: 'rgba(0,0,0,0.25)', border: '1px solid rgba(255,255,255,0.06)',
          fontSize: 'var(--type-micro)', color: 'var(--text-muted)',
        }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: '4px' }}>
            <strong style={{ color: '#E2E8F0' }}>Trade trace · order {order.id}</strong>
            <button onClick={() => setTrace(null)} style={{ background: 'transparent', border: 'none', color: 'var(--text-muted)', cursor: 'pointer' }}>✕</button>
          </div>
          {trace.error ? (
            <div style={{ color: '#E89191' }}>{trace.error}</div>
          ) : (
            <>
              <div>
                fill ₹{Number(trace.order?.fill_price || 0).toFixed(2)}
                {trace.order?.fill_source ? ` via ${trace.order.fill_source}` : ''}
                {trace.order?.fill_age_ms != null ? ` (${Math.round(Number(trace.order.fill_age_ms) / 1000)}s old)` : ''}
                {trace.order?.exit_reason ? ` · exit ${trace.order.exit_reason} @ ₹${Number(trace.order.exit_price || 0).toFixed(2)}` : ''}
              </div>
              <div style={{ marginTop: '4px', display: 'grid', gap: '2px' }}>
                {(trace.events || []).map((e, i) => (
                  <div key={i} style={{ display: 'flex', gap: '6px' }}>
                    <span style={{ color: 'var(--color-accent-blue)', minWidth: '150px' }}>{e.event_type}</span>
                    <span>{new Date(e.created_at).toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', hour12: false })}</span>
                    <span style={{ opacity: 0.75, overflow: 'hidden', textOverflow: 'ellipsis' }}>
                      {e.details ? JSON.stringify(e.details).slice(0, 120) : ''}
                    </span>
                  </div>
                ))}
                {(!trace.events || trace.events.length === 0) && <div>no events recorded</div>}
              </div>
            </>
          )}
        </div>
      )}
    </div>
  )
}

// ─────────────────────────────────────────────────────────────────────────────
// Order Book panel
// ─────────────────────────────────────────────────────────────────────────────

const FILTERS = ['all', 'open pending', 'open', 'complete', 'cancelled']

export default function PaperOrderBook({ onRefresh }) {
  const orders = usePaperTradingStore(s => s.orders)
  const [filter, setFilter] = useState('all')

  const visible = filter === 'all' ? orders : orders.filter(o => o.status === filter)

  const tabStyle = (active) => ({
    padding: '4px 10px', borderRadius: '6px', fontSize: 'var(--type-label)', fontWeight: 600,
    cursor: 'pointer', fontFamily: 'var(--font-mono)', transition: 'all 0.12s',
    background: active ? 'rgba(255,255,255,0.1)' : 'none',
    border: active ? '1px solid rgba(255,255,255,0.15)' : '1px solid transparent',
    color: active ? '#E2E8F0' : 'var(--text-muted)',
    textTransform: 'capitalize',
  })

  return (
    <div style={{ fontFamily: 'var(--font-mono)' }}>
      {/* Filter tabs */}
      <div style={{ display: 'flex', gap: '4px', marginBottom: '12px', flexWrap: 'wrap' }}>
        {FILTERS.map(f => (
          <button key={f} style={tabStyle(filter === f)} onClick={() => setFilter(f)}>
            {f === 'all' ? 'All' : STATUS_META[f]?.label || f}
            {f !== 'all' && (
              <span style={{ marginLeft: '4px', color: 'var(--text-muted)', fontWeight: 400 }}>
                ({orders.filter(o => o.status === f).length})
              </span>
            )}
          </button>
        ))}
      </div>

      {visible.length === 0 ? (
        <div style={{ textAlign: 'center', padding: '24px 0', color: 'var(--text-muted)', fontSize: 'var(--type-sm)' }}>
          No orders
        </div>
      ) : (
        <div>
          {/* Header */}
          <div style={{
            display: 'grid',
            gridTemplateColumns: '1.4fr 0.6fr 0.7fr 0.7fr 0.7fr 0.7fr 0.8fr 0.8fr auto',
            gap: '6px', padding: '0 0 8px',
            borderBottom: '1px solid rgba(255,255,255,0.08)',
            fontSize: 'var(--type-micro)', color: 'var(--text-muted)',
            textTransform: 'uppercase', letterSpacing: '0.07em',
          }}>
            <div>Position</div>
            <div>Status</div>
            <div>Entry</div>
            <div>LTP/Exit</div>
            <div style={{ color: 'rgba(92,214,138,0.5)' }}>TP</div>
            <div style={{ color: 'rgba(232,145,145,0.5)' }}>SL</div>
            <div>P&L%</div>
            <div>P&L ₹</div>
            <div />
          </div>
          {visible.map(o => (
            <OrderRow key={o.id} order={o} onRefresh={onRefresh} />
          ))}
        </div>
      )}
    </div>
  )
}
