import React, { useState, useEffect, useCallback, useRef } from 'react'
import ConfirmModal from '../../components/ui/ConfirmModal'
import { TrendingUp, TrendingDown, Plus, X, RefreshCw, Settings, Zap, ZapOff, RotateCcw } from 'lucide-react'
import usePaperTradingStore from '../../stores/paperTradingStore'
import useMarketStore from '../../stores/marketStore'
import {
  fetchPaperAccount,
  fetchPaperPositions,
  openPaperPosition,
  closePaperPosition,
  fetchPaperHistory,
  fetchPaperConfig,
  updatePaperConfig,
  fetchPaperOrders,
  placeManualOrder,
  fetchOptionsChain,
  fetchPaperStats,
} from '../../services/paperTradingApi'
import { pollWhileVisible } from '../../utils/pollWhileVisible'
import PaperOrderBook from './PaperOrderBook'
import PaperTradingHistory from './PaperTradingHistory'
import { ExecStatusPanel } from './ExecStatusPanel'
import { SignalDiagnosticPanel } from './SignalDiagnosticPanel'

// BANKNIFTY disabled 2026-07-07 — negative per-trade edge across all users
// (see CLAUDE.md). Backend enforces this via TRADABLE_SYMBOLS regardless of
// what the form shows; this list is just kept in sync for the UI.
const SUPPORTED_SYMBOLS = ['NIFTY']
const pnlColor = (val) => val > 0 ? '#5CD68A' : val < 0 ? '#E89191' : 'rgba(255,255,255,0.6)'
const fmtRs = (val) => val != null
  ? (val >= 0 ? '+₹' : '-₹') + Math.abs(val).toLocaleString('en-IN', { maximumFractionDigits: 0 })
  : '—'
const fmt = (val, d = 2) => val != null ? (val >= 0 ? '+' : '') + Number(val).toFixed(d) : '—'

const inpStyle = {
  background: 'rgba(255,255,255,0.05)', border: '1px solid rgba(255,255,255,0.1)',
  borderRadius: '8px', color: '#E2E8F0', padding: '8px 12px', fontSize: 'var(--type-sm)',
  outline: 'none', width: '100%', fontFamily: 'var(--font-mono)', boxSizing: 'border-box',
}
const lblStyle = { fontSize: 'var(--type-label)', color: 'var(--text-secondary)', marginBottom: '4px', display: 'block', fontWeight: 500 }

// ─────────────────────────────────────────────────────────────────────────────
// Options Chain Strike Picker
// ─────────────────────────────────────────────────────────────────────────────
function ChainStrikePicker({ symbol, onPick, selectedStrike, selectedType, orderType }) {
  const [chain, setChain] = useState([])
  const [spot, setSpot] = useState(null)
  const [chainExpiry, setChainExpiry] = useState('')
  const [chainAge, setChainAge] = useState(null)
  const [chainAsOf, setChainAsOf] = useState(null)
  const [chainState, setChainState] = useState(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const listRef = useRef(null)

  const loadChain = useCallback(async (sym) => {
    setLoading(true)
    setError('')
    try {
      const data = await fetchOptionsChain(sym)
      setChain(data.chain || [])
      setSpot(data.spot || null)
      setChainExpiry(data.expiry || '')
      setChainAge(data.age_secs ?? null)
      setChainAsOf(data.as_of || null)
      setChainState(data.state || null)
    } catch (e) {
      setError(e.message || 'Option chain unavailable (engine may be loading)')
      setChain([])
    } finally {
      setLoading(false)
    }
  }, [])

  // 2026-11-02: the ticket used to load the chain ONCE on mount, so a ticket
  // left open for 20 minutes auto-filled limit/SL/TP from a 20-minute-old
  // premium while the panel said "live prices". Poll while visible instead.
  useEffect(() => {
    loadChain(symbol)
    const stop = pollWhileVisible(() => loadChain(symbol), 5000)
    return stop
  }, [symbol, loadChain])

  // Scroll ATM strike into view after chain loads
  useEffect(() => {
    if (chain.length > 0 && spot && listRef.current) {
      const atm = chain.reduce((best, row) =>
        Math.abs(row.strike - spot) < Math.abs(best.strike - spot) ? row : best
      , chain[0])
      const el = listRef.current.querySelector(`[data-strike="${atm.strike}"]`)
      if (el) el.scrollIntoView({ block: 'center', behavior: 'smooth' })
    }
  }, [chain, spot])

  if (loading) return (
    <div style={{ padding: '12px', textAlign: 'center', color: 'var(--text-muted)', fontSize: 'var(--type-sm)' }}>
      Loading option chain…
    </div>
  )

  if (error) return (
    <div style={{ padding: '8px', display: 'flex', gap: '8px', alignItems: 'center' }}>
      <span style={{ fontSize: 'var(--type-label)', color: '#E89191', flex: 1 }}>{error}</span>
      <button onClick={() => loadChain(symbol)} style={{
        fontSize: 'var(--type-micro)', padding: '3px 8px', borderRadius: '5px', cursor: 'pointer',
        background: 'rgba(255,255,255,0.06)', border: '1px solid rgba(255,255,255,0.1)', color: 'var(--text-secondary)',
        fontFamily: 'var(--font-mono)',
      }}>Retry</button>
    </div>
  )

  if (chain.length === 0) return (
    <div style={{ padding: '10px', textAlign: 'center', color: 'var(--text-muted)', fontSize: 'var(--type-label)' }}>
      No chain data
    </div>
  )

  const atmStrike = chain.reduce((best, row) =>
    Math.abs(row.strike - (spot || 0)) < Math.abs(best.strike - (spot || 0)) ? row : best
  , chain[0]).strike

  return (
    <div>
      {/* Header row */}
      <div style={{
        display: 'flex', justifyContent: 'space-between', alignItems: 'center',
        marginBottom: '6px',
      }}>
        <div style={{ fontSize: 'var(--type-micro)', color: 'var(--text-muted)', letterSpacing: '0.05em' }}>
          CHAIN · {chainExpiry}
          {spot ? <span style={{ color: 'var(--text-secondary)', marginLeft: '6px' }}>SPOT ₹{spot.toFixed(0)}</span> : null}
          {chainAge != null ? (
            <span style={{ marginLeft: '6px', color: chainAge > 180 ? 'var(--color-warning)' : 'var(--text-muted)' }}>
              · {chainAge}s old{chainState && chainState !== 'LIVE' ? ` · ${chainState}` : ''}
            </span>
          ) : null}
        </div>
        <button onClick={() => loadChain(symbol)} title="Refresh chain" style={{
          background: 'none', border: 'none', color: 'var(--text-muted)', cursor: 'pointer', padding: '2px',
        }}><RotateCcw size={10} /></button>
      </div>

      {/* Column headers */}
      <div style={{
        display: 'grid', gridTemplateColumns: '1fr 70px 70px',
        gap: '4px', padding: '4px 6px',
        fontSize: 'var(--type-micro)', color: 'var(--text-muted)', letterSpacing: '0.06em', textTransform: 'uppercase',
      }}>
        <div style={{ textAlign: 'center' }}>Strike</div>
        <div style={{ textAlign: 'center', color: 'rgba(79,209,197,0.6)' }}>CE LTP</div>
        <div style={{ textAlign: 'center', color: 'rgba(221,107,32,0.6)' }}>PE LTP</div>
      </div>

      {/* Strike rows */}
      <div ref={listRef} style={{
        maxHeight: '180px', overflowY: 'auto',
        border: '1px solid rgba(255,255,255,0.07)', borderRadius: '8px',
        scrollbarWidth: 'thin', scrollbarColor: 'rgba(255,255,255,0.1) transparent',
      }}>
        {chain.map(row => {
          const isAtm = row.strike === atmStrike
          const ceSel = selectedStrike === row.strike && selectedType === 'CE'
          const peSel = selectedStrike === row.strike && selectedType === 'PE'
          const ceLtp = row.CE?.ltp ?? null
          const peLtp = row.PE?.ltp ?? null

          return (
            <div
              key={row.strike}
              data-strike={row.strike}
              style={{
                display: 'grid', gridTemplateColumns: '1fr 70px 70px',
                gap: '4px', alignItems: 'center',
                background: isAtm ? 'rgba(255,255,255,0.04)' : 'transparent',
                borderBottom: '1px solid rgba(255,255,255,0.03)',
              }}
            >
              {/* Strike label */}
              <div style={{
                padding: '6px 8px', fontSize: 'var(--type-sm)', fontWeight: isAtm ? 700 : 500,
                color: isAtm ? '#E2E8F0' : 'rgba(255,255,255,0.65)',
                display: 'flex', alignItems: 'center', gap: '4px',
              }}>
                {row.strike}
                {isAtm && (
                  <span style={{
                    fontSize: 'var(--type-micro)', padding: '1px 4px', borderRadius: '3px',
                    background: 'rgba(201,180,115,0.15)', color: 'var(--color-warning)', fontWeight: 700,
                  }}>ATM</span>
                )}
              </div>

              {/* CE cell */}
              <button
                type="button"
                onClick={() => onPick(row.strike, 'CE', ceLtp, chainExpiry, chainAge)}
                style={{
                  padding: '5px 4px', fontSize: 'var(--type-label)', fontWeight: 600, cursor: ceLtp ? 'pointer' : 'default',
                  textAlign: 'center', fontFamily: 'var(--font-mono)',
                  background: ceSel ? 'rgba(79,209,197,0.18)' : 'transparent',
                  border: ceSel ? '1px solid rgba(79,209,197,0.35)' : '1px solid transparent',
                  borderRadius: '5px',
                  color: ceLtp != null ? 'var(--instrument-call)' : 'var(--text-muted)',
                  transition: 'all 0.1s',
                }}
              >
                {ceLtp != null ? ceLtp.toFixed(1) : '—'}
              </button>

              {/* PE cell */}
              <button
                type="button"
                onClick={() => onPick(row.strike, 'PE', peLtp, chainExpiry, chainAge)}
                style={{
                  padding: '5px 4px', fontSize: 'var(--type-label)', fontWeight: 600, cursor: peLtp ? 'pointer' : 'default',
                  textAlign: 'center', fontFamily: 'var(--font-mono)',
                  background: peSel ? 'rgba(221,107,32,0.18)' : 'transparent',
                  border: peSel ? '1px solid rgba(221,107,32,0.35)' : '1px solid transparent',
                  borderRadius: '5px',
                  color: peLtp != null ? 'var(--instrument-put)' : 'var(--text-muted)',
                  transition: 'all 0.1s',
                }}
              >
                {peLtp != null ? peLtp.toFixed(1) : '—'}
              </button>
            </div>
          )
        })}
      </div>
    </div>
  )
}

// ─────────────────────────────────────────────────────────────────────────────
// Unified Trade Form (MARKET + LIMIT)
// ─────────────────────────────────────────────────────────────────────────────
function TradeForm({ activeSymbol, onSuccess, onCancel }) {
  const [orderType, setOrderType] = useState('MARKET')
  const [symbol, setSymbol] = useState(activeSymbol || 'NIFTY')
  const [expiry, setExpiry] = useState('')
  const [strike, setStrike] = useState('')
  const [optionType, setOptionType] = useState('CE')
  const [lots, setLots] = useState(1)
  const [limitPrice, setLimitPrice] = useState('')
  const [stopLoss, setStopLoss] = useState('')
  const [targetPrice, setTargetPrice] = useState('')
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')

  const handlePickStrike = (strikeVal, type, ltp, chainExpiry, chainAgeSecs) => {
    setStrike(String(strikeVal))
    setOptionType(type)
    if (chainExpiry && !expiry) setExpiry(chainExpiry)
    // 2026-11-02: never auto-fill the ticket from a premium that is no longer
    // fresh. A stale price silently became the user's limit, SL and TP.
    const _freshEnough = chainAgeSecs == null || chainAgeSecs <= 60
    if (orderType === 'LIMIT' && ltp != null && _freshEnough) {
      setLimitPrice(Number(ltp).toFixed(2))
      // Auto-suggest SL/TP at 20% below / 30% above entry (intraday realistic defaults)
      setStopLoss((ltp * 0.80).toFixed(2))
      setTargetPrice((ltp * 1.30).toFixed(2))
    } else if (orderType === 'LIMIT' && ltp != null && !_freshEnough) {
      setError(`Chain is ${Math.round(chainAgeSecs)}s old — prices were not auto-filled. Refresh and pick again.`)
    }
  }

  const handleSubmit = async (e) => {
    e.preventDefault()
    setError('')
    if (!strike) { setError('Select or enter a strike'); return }
    if (!expiry) { setError('Expiry date is required'); return }
    if (orderType === 'LIMIT' && !limitPrice) { setError('Enter a limit price'); return }

    setLoading(true)
    try {
      if (orderType === 'MARKET') {
        await openPaperPosition({
          symbol, expiry, strike: parseInt(strike, 10),
          option_type: optionType, lots: parseInt(lots, 10),
        })
      } else {
        await placeManualOrder({
          symbol, expiry, strike: parseInt(strike, 10),
          option_type: optionType, lots: parseInt(lots, 10),
          limit_price: limitPrice ? parseFloat(limitPrice) : null,
          stoploss: stopLoss ? parseFloat(stopLoss) : null,
          target_price: targetPrice ? parseFloat(targetPrice) : null,
        })
      }
      onSuccess()
    } catch (err) {
      setError(err.message || 'Failed to place order')
    } finally {
      setLoading(false)
    }
  }

  const isLimit = orderType === 'LIMIT'

  return (
    <form onSubmit={handleSubmit} style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
      {/* Order type toggle */}
      <div style={{ display: 'flex', gap: '6px' }}>
        {['MARKET', 'LIMIT'].map(t => (
          <button key={t} type="button" onClick={() => setOrderType(t)} style={{
            flex: 1, padding: '7px', borderRadius: '8px', fontSize: 'var(--type-sm)', fontWeight: 700,
            cursor: 'pointer', fontFamily: 'var(--font-mono)', letterSpacing: '0.05em',
            transition: 'all 0.15s',
            background: orderType === t
              ? (t === 'MARKET' ? 'rgba(92,214,138,0.15)' : 'rgba(201,180,115,0.12)')
              : 'rgba(255,255,255,0.04)',
            border: `1px solid ${orderType === t
              ? (t === 'MARKET' ? 'rgba(92,214,138,0.35)' : 'rgba(201,180,115,0.3)')
              : 'rgba(255,255,255,0.08)'}`,
            color: orderType === t
              ? (t === 'MARKET' ? '#5CD68A' : 'var(--color-warning)')
              : 'rgba(255,255,255,0.4)',
          }}>{t}</button>
        ))}
      </div>

      {/* Symbol + lots row */}
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '10px' }}>
        <div>
          <label style={lblStyle}>Symbol</label>
          <select value={symbol} onChange={e => { setSymbol(e.target.value); setStrike(''); setExpiry('') }} style={inpStyle}>
            {SUPPORTED_SYMBOLS.map(s => <option key={s} value={s}>{s}</option>)}
          </select>
        </div>
        <div>
          <label style={lblStyle}>Lots</label>
          <input
            type="number" min={1} max={50} value={lots}
            onChange={e => setLots(e.target.value)} style={inpStyle} required
          />
        </div>
      </div>

      {/* Chain picker */}
      <div>
        <label style={lblStyle}>
          Strike &amp; Option Type
          {strike && (
            <span style={{ marginLeft: '8px', color: optionType === 'CE' ? 'var(--instrument-call)' : 'var(--instrument-put)', fontWeight: 700 }}>
              {strike} {optionType}
            </span>
          )}
        </label>
        <ChainStrikePicker
          symbol={symbol}
          onPick={handlePickStrike}
          selectedStrike={strike ? parseInt(strike, 10) : null}
          selectedType={optionType}
          orderType={orderType}
        />
      </div>

      {/* Manual override: strike + expiry */}
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '10px' }}>
        <div>
          <label style={lblStyle}>Strike (override)</label>
          <input
            type="number" value={strike} onChange={e => setStrike(e.target.value)}
            placeholder="e.g. 24500" style={inpStyle}
          />
        </div>
        <div>
          <label style={lblStyle}>Expiry Date</label>
          <input
            type="date" value={expiry} onChange={e => setExpiry(e.target.value)}
            style={inpStyle} required
          />
        </div>
      </div>

      {/* CE / PE toggle */}
      <div style={{ display: 'flex', gap: '8px' }}>
        {['CE', 'PE'].map(t => (
          <button key={t} type="button" onClick={() => setOptionType(t)} style={{
            flex: 1, padding: '8px', borderRadius: '8px', fontSize: 'var(--type-sm)', fontWeight: 600,
            cursor: 'pointer', fontFamily: 'var(--font-mono)', transition: 'all 0.15s',
            background: optionType === t ? (t === 'CE' ? 'rgba(79,209,197,0.15)' : 'rgba(221,107,32,0.15)') : 'rgba(255,255,255,0.04)',
            border: `1px solid ${optionType === t ? (t === 'CE' ? 'rgba(79,209,197,0.4)' : 'rgba(221,107,32,0.4)') : 'rgba(255,255,255,0.08)'}`,
            color: optionType === t ? (t === 'CE' ? 'var(--instrument-call)' : 'var(--instrument-put)') : 'rgba(255,255,255,0.5)',
          }}>{t}</button>
        ))}
      </div>

      {/* LIMIT-only fields */}
      {isLimit && (
        <div style={{
          background: 'rgba(201,180,115,0.04)', border: '1px solid rgba(201,180,115,0.12)',
          borderRadius: '10px', padding: '12px',
        }}>
          <div style={{ fontSize: 'var(--type-micro)', color: 'rgba(201,180,115,0.6)', fontWeight: 700, marginBottom: '10px', textTransform: 'uppercase', letterSpacing: '0.07em' }}>
            Limit Order Prices
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: '10px' }}>
            <div>
              <label style={{ ...lblStyle, color: 'var(--color-warning)' }}>Limit Price ₹</label>
              <input
                type="number" step="0.05" value={limitPrice}
                onChange={e => setLimitPrice(e.target.value)}
                placeholder="Entry price" style={{ ...inpStyle, borderColor: 'rgba(201,180,115,0.2)' }}
                required={isLimit}
              />
            </div>
            <div>
              <label style={{ ...lblStyle, color: 'rgba(232,145,145,0.7)' }}>Stop Loss ₹</label>
              <input
                type="number" step="0.05" value={stopLoss}
                onChange={e => setStopLoss(e.target.value)}
                placeholder="Optional" style={{ ...inpStyle, borderColor: 'rgba(232,145,145,0.12)' }}
              />
            </div>
            <div>
              <label style={{ ...lblStyle, color: 'rgba(92,214,138,0.7)' }}>Target ₹</label>
              <input
                type="number" step="0.05" value={targetPrice}
                onChange={e => setTargetPrice(e.target.value)}
                placeholder="Optional" style={{ ...inpStyle, borderColor: 'rgba(92,214,138,0.12)' }}
              />
            </div>
          </div>
          <div style={{ fontSize: 'var(--type-micro)', color: 'var(--text-muted)', marginTop: '8px' }}>
            Order fills when LTP ≤ limit price (checked every 30s by auto-exec engine)
          </div>
        </div>
      )}

      {error && <div style={{ color: '#E89191', fontSize: 'var(--type-sm)' }}>{error}</div>}

      {/* Submit / Cancel */}
      <div style={{ display: 'flex', gap: '8px' }}>
        <button type="submit" disabled={loading} style={{
          flex: 1, padding: '10px', borderRadius: '8px', fontSize: 'var(--type-sm)', fontWeight: 600,
          cursor: loading ? 'not-allowed' : 'pointer', fontFamily: 'var(--font-mono)',
          background: loading ? 'rgba(92,214,138,0.05)' : (isLimit ? 'rgba(201,180,115,0.12)' : 'rgba(92,214,138,0.15)'),
          border: `1px solid ${isLimit ? 'rgba(201,180,115,0.3)' : 'rgba(92,214,138,0.3)'}`,
          color: isLimit ? 'var(--color-warning)' : '#5CD68A',
        }}>
          {loading ? 'Placing…' : isLimit ? 'Place Limit Order' : 'Open Market Trade'}
        </button>
        <button type="button" onClick={onCancel} style={{
          padding: '10px 16px', borderRadius: '8px', fontSize: 'var(--type-sm)', fontWeight: 500,
          cursor: 'pointer', fontFamily: 'var(--font-mono)',
          background: 'rgba(255,255,255,0.04)', border: '1px solid rgba(255,255,255,0.08)', color: 'var(--text-secondary)',
        }}>Cancel</button>
      </div>
    </form>
  )
}

// ─────────────────────────────────────────────────────────────────────────────
// Auto-Exec settings panel
// ─────────────────────────────────────────────────────────────────────────────
function InfoTooltip({ text }) {
  const [show, setShow] = useState(false)
  return (
    <span style={{ position: 'relative', display: 'inline-flex', alignItems: 'center', marginLeft: '4px' }}>
      <span
        onMouseEnter={() => setShow(true)}
        onMouseLeave={() => setShow(false)}
        style={{
          display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
          width: '13px', height: '13px', borderRadius: '50%',
          background: 'rgba(255,255,255,0.12)', color: 'var(--text-secondary)',
          fontSize: 'var(--type-micro)', fontWeight: 700, cursor: 'default', lineHeight: 1,
          border: '1px solid rgba(255,255,255,0.2)', flexShrink: 0,
        }}
      >i</span>
      {show && (
        <span style={{
          position: 'absolute', bottom: '18px', left: '50%', transform: 'translateX(-50%)',
          background: '#1A2332', border: '1px solid rgba(255,255,255,0.15)',
          borderRadius: '6px', padding: '6px 9px', fontSize: 'var(--type-micro)',
          color: 'var(--text-primary-alt)', whiteSpace: 'normal',
          width: '200px', zIndex: 999, lineHeight: '1.5', pointerEvents: 'none',
          boxShadow: '0 4px 16px rgba(0,0,0,0.5)',
        }}>
          {text}
        </span>
      )}
    </span>
  )
}

function AutoExecSettings({ config, onSave }) {
  const [local, setLocal] = useState(config)
  const [saving, setSaving] = useState(false)
  const [saved, setSaved] = useState(false)
  const [fieldErrors, setFieldErrors] = useState({})

  const field = (key, label, type = 'number', step = 1, min, max, tooltip, optional = false) => {
    const val = parseFloat(local[key])
    const inRange = type === 'number' && !isNaN(val) &&
      (min == null || val >= parseFloat(min)) &&
      (max == null || val <= parseFloat(max))
    const hasError = !!fieldErrors[key]
    return (
      <div key={key}>
        <label style={{ fontSize: 'var(--type-micro)', color: hasError ? '#E89191' : 'var(--text-muted)', display: 'flex', alignItems: 'center', marginBottom: '3px' }}>
          {label}
          {optional && (
            <span style={{ marginLeft: '4px', fontSize: 'var(--type-micro)', padding: '1px 4px', borderRadius: '3px',
              background: 'rgba(74,127,179,0.1)', color: 'rgba(74,127,179,0.6)', fontWeight: 700, letterSpacing: '0.04em' }}>
              OPTIONAL
            </span>
          )}
          {tooltip && <InfoTooltip text={tooltip} />}
        </label>
        <div style={{ position: 'relative' }}>
          <input
            type={type}
            step={step}
            min={min}
            max={max}
            value={local[key] ?? ''}
            onChange={e => {
              setLocal(p => ({ ...p, [key]: type === 'number' ? parseFloat(e.target.value) : e.target.value }))
              if (fieldErrors[key]) setFieldErrors(p => { const n = { ...p }; delete n[key]; return n })
            }}
            style={{
              width: '100%', background: 'rgba(255,255,255,0.05)',
              border: `1px solid ${hasError ? 'rgba(239,68,68,0.6)' : inRange ? 'rgba(92,214,138,0.35)' : 'rgba(255,99,71,0.4)'}`,
              borderRadius: '6px', color: '#E2E8F0', padding: '6px 20px 6px 8px', fontSize: 'var(--type-sm)',
              outline: 'none', fontFamily: 'var(--font-mono)',
            }}
          />
          {type === 'number' && !hasError && (
            <span style={{
              position: 'absolute', right: '6px', top: '50%', transform: 'translateY(-50%)',
              fontSize: 'var(--type-micro)', lineHeight: 1, pointerEvents: 'none',
              color: inRange ? '#5CD68A' : 'rgba(232,145,145,0.8)',
            }}>
              {inRange ? '✓' : '✗'}
            </span>
          )}
        </div>
        {hasError && (
          <div style={{ fontSize: 'var(--type-micro)', color: '#E89191', marginTop: '2px' }}>
            {fieldErrors[key]}
          </div>
        )}
        {type === 'number' && min != null && max != null && !hasError && (
          <div style={{ fontSize: 'var(--type-micro)', color: 'var(--text-muted)', marginTop: '2px' }}>
            {optional ? <span style={{ color: 'rgba(74,127,179,0.4)' }}>0 = disabled · </span> : null}
            {min} – {max}
          </div>
        )}
      </div>
    )
  }

  const handleSave = async () => {
    setSaving(true)
    setFieldErrors({})
    try {
      await onSave(local)
      setSaved(true)
      setTimeout(() => setSaved(false), 2000)
    } catch (err) {
      const msg = err.message || ''
      // Backend errors: "<field_name> must be <range>" — map to the specific field
      const match = msg.match(/^([a-z_]+)\s+must be\s*(.+)/i)
      if (match) {
        setFieldErrors({ [match[1]]: `Must be ${match[2]}` })
      } else {
        setFieldErrors({ _general: msg || 'Save failed — check values and retry' })
      }
    } finally {
      setSaving(false)
    }
  }

  const sectionTitle = (t) => (
    <div style={{ fontSize: 'var(--type-micro)', fontWeight: 700, color: 'var(--text-muted)',
      textTransform: 'uppercase', letterSpacing: '0.08em', marginBottom: '8px', marginTop: '14px' }}>{t}</div>
  )

  const toggle = (key, label, tooltip) => (
    <div key={key} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
      <label style={{ fontSize: 'var(--type-label)', color: 'var(--text-secondary)', display: 'flex', alignItems: 'center' }}>
        {label}
        {tooltip && <InfoTooltip text={tooltip} />}
      </label>
      <button type="button" onClick={() => setLocal(p => ({ ...p, [key]: !p[key] }))} style={{
        width: '36px', height: '20px', borderRadius: '10px', border: 'none', cursor: 'pointer',
        background: local[key] ? 'rgba(92,214,138,0.4)' : 'rgba(255,255,255,0.1)',
        position: 'relative', transition: 'background 0.2s',
      }}>
        <span style={{
          position: 'absolute', top: '3px',
          left: local[key] ? '18px' : '3px',
          width: '14px', height: '14px', borderRadius: '50%',
          background: local[key] ? '#5CD68A' : 'rgba(255,255,255,0.4)',
          transition: 'left 0.2s',
        }} />
      </button>
    </div>
  )

  return (
    <div style={{
      background: 'rgba(255,255,255,0.02)', border: '1px solid rgba(255,255,255,0.07)',
      borderRadius: '12px', padding: '14px', marginBottom: '14px',
    }}>
      <div style={{ fontSize: 'var(--type-label)', fontWeight: 700, color: 'var(--text-secondary)', marginBottom: '4px', textTransform: 'uppercase', letterSpacing: '0.07em' }}>
        Auto-Execution Settings
      </div>

      {/* Entry Controls */}
      {sectionTitle('Entry Controls')}
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: '10px', marginBottom: '8px' }}>
        {field('min_signal_score', 'Min Signal Score', 'number', 5, 50, 100, 'Minimum confidence score (50–100) for a signal to trigger a trade. Below 70 = noisy, low-quality entries. Recommended: 75–90. Start at 85 and lower only if trades are too rare.')}
        {field('capital_per_signal_pct', 'Capital / Signal %', 'number', 0.5, 0.5, 100, '% of virtual balance deployed per trade. 5% on ₹10L = ₹50,000 per position. Higher % = bigger wins AND bigger losses. Recommended: 3–10% for testing; your call on how aggressive to be.')}
        {field('max_lots_per_order', 'Max Lots / Order', 'number', 1, 1, 200, 'Hard cap on lots per ALGO order. NIFTY lot = 65 units. 1 lot at ₹100 premium = ₹6,500 cost. Engine still computes lots from capital%; this cap prevents runaway sizing. Recommended: 2–10 for testing.')}
        {field('max_concurrent_orders', 'Max Open Positions', 'number', 1, 1, 5, 'Max simultaneous open positions. More than 3 makes risk management harder to track manually. Recommended: 1–3.')}
        {field('min_rr_ratio', 'Min R:R Ratio', 'number', 0.1, 1.0, 3.0, 'Minimum reward-to-risk ratio. 1.0 = TP and SL are equal distance. Below 1.0 is negative expectancy — you need >50% win rate just to break even. Recommended: 1.2–2.0.')}
        {field('max_daily_algo_trades', 'Max Trades/Strike/Day', 'number', 1, 0, 8, 'Max ALGO trades per strike per day (0 = unlimited). Prevents endlessly recycling the same losing strike. Recommended: 2–4.', true)}
      </div>

      {/* Re-Entry Cooldowns */}
      {sectionTitle('Re-Entry Cooldowns (same strike)')}
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '10px', marginBottom: '8px' }}>
        {field('profit_cooldown_secs', 'After Win (seconds)', 'number', 30, 60, 1800, 'Wait before re-entering the same strike after a winning trade. 180s = 3 min. Short wins are often noise; a brief pause avoids chasing. Recommended: 120–300s.')}
        {field('loss_cooldown_secs', 'After Loss (seconds)', 'number', 60, 120, 3600, 'Wait before re-entering the same strike after a loss. 600s = 10 min. Enough time for conditions to change. Recommended: 300–900s (5–15 min).')}
      </div>

      {/* TP/SL Controls */}
      {sectionTitle('TP / SL Fallback (used when analytics has no structural target)')}
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '10px', marginBottom: '4px' }}>
        {field('default_tp_pct', 'Fallback TP %', 'number', 1, 2, 100, 'Take-profit % of entry price used as fallback. Note: the engine has a 12% SL hard floor — so TP should be ≥15% to maintain ≥1.0 R:R when SL is floored. 30% on ₹100 entry = TP at ₹130. Recommended: 25–50%.')}
        {field('default_sl_pct', 'Fallback SL %', 'number', 1, 2, 40, 'Stop-loss % of entry price. The engine enforces a hard minimum of 12% at trade time — any value below 12% is automatically raised to 12%. 20% on ₹100 entry = SL at ₹80. Recommended: 15–25%.')}
      </div>
      <div style={{ fontSize: 'var(--type-micro)', color: 'var(--text-muted)', marginBottom: '8px', padding: '4px 0' }}>
        ⚠ Engine hard floor: SL is always ≥ max(10pts flat, 12% of premium) at trade time regardless of this setting.
      </div>
      <div style={{ marginBottom: '8px' }}>
        {toggle('use_analytics_tp_sl', 'Use signal engine analytics for TP/SL (recommended)', 'When ON, TP/SL levels come from structural analysis (SMC zones, OI walls, ATR). When OFF, only the fallback % values above are used — analytics always produces better levels.')}
      </div>

      {/* 2026-11-04 (P2/P4/P5): risk ownership + integrity switches */}
      {sectionTitle('Risk ownership & execution integrity')}
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '10px', marginBottom: '4px' }}>
        <div>
          <div style={{ fontSize: 'var(--type-micro)', color: 'var(--text-muted)', marginBottom: '3px' }}>TP/SL ownership</div>
          <select
            value={config?.tp_sl_mode || 'managed'}
            onChange={(e) => handleSaveSettings({ tp_sl_mode: e.target.value })}
            style={{ width: '100%', background: 'var(--panel-bg, #0B1220)', color: '#E2E8F0', border: '1px solid var(--border-color, #30363d)', borderRadius: '6px', padding: '6px', fontSize: 'var(--type-label)' }}
          >
            <option value="managed">Managed — analytics may refine, never widens your SL</option>
            <option value="fixed">Fixed — use my % exactly</option>
          </select>
        </div>
        {field('blind_close_minutes', 'Close unmonitored after (min)', 'number', 1, 1, 120, 'If a position has no live price (strike rolled off the chain), it is closed at the last known price after this many minutes instead of being carried all day.')}
      </div>
      <div style={{ marginBottom: '8px' }}>
        {toggle('sizing_boost_enabled', 'Allow score/ADX position-size boost (up to 1.5x)', 'OFF (default) = every trade uses exactly your capital_per_signal_pct. ON = strong signals may size up to 1.5x that budget. This used to be applied silently.')}
      </div>
      <div style={{ marginBottom: '8px' }}>
        {toggle('drawdown_reset_daily', 'Reset max-drawdown baseline each morning', 'ON (default) = the drawdown gate measures today\'s drawdown. OFF = it measures from your lifetime peak, which can block auto-execution indefinitely after one bad run.')}
      </div>

      {/* Trailing SL */}
      {sectionTitle('Trailing SL (locks in profits as price moves in your favour)')}
      <div style={{ marginBottom: '8px' }}>
        {toggle('trailing_sl_enabled', 'Enable trailing SL', 'Activates a stop-loss that moves up as the position profits, locking in gains. SL never moves below entry price — worst case is a breakeven exit.')}
      </div>
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '10px', marginBottom: '4px' }}>
        {field('trailing_sl_trigger_pct', 'Activate at % profit', 'number', 1, 5, 20, 'Position must reach this % gain before trailing SL activates. 5% = activates early, locks in gains sooner. 20% = waits for a larger move before trailing. Recommended: 8–15%.')}
        {field('trailing_sl_distance_pct', 'Trail distance % of entry', 'number', 1, 5, 20, 'SL sits this far below current price (as % of entry). Must be LESS than trigger %. E.g. trigger=10%, distance=5%: at ₹110 ltp on ₹100 entry, SL moves to ₹95. Recommended: 5–10%.')}
      </div>
      <div style={{ fontSize: 'var(--type-micro)', color: 'var(--text-muted)', marginBottom: '8px', padding: '4px 0' }}>
        ⚠ Trail distance must be &lt; trigger %, otherwise the SL fires and immediately hits on the same tick.
      </div>

      {/* Breakeven SL */}
      {sectionTitle('Breakeven & Flip Controls')}
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '10px', marginBottom: '8px' }}>
        {field('breakeven_sl_trigger_pct', 'Move SL to breakeven at %', 'number', 1, 3, 10, 'Move SL to entry price once position gains this %. Guarantees no loss if trade reverses after this point. 3% activates very early; 10% waits for a clearer move. Recommended: 5–8%.')}
        {field('flip_score_threshold', 'Flip signal min score', 'number', 1, 70, 100, 'Minimum score a conflicting signal needs to force-close a position and flip direction. Below 70 = too many noise flips. High value = fewer flips but slower to reverse a wrong call. Recommended: 80–90.')}
      </div>

      {/* Post-SL Safety */}
      {sectionTitle('Post-SL Re-entry Safety')}
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '10px', marginBottom: '8px' }}>
        {field('post_sl_cooldown_secs', 'SL cooldown (seconds)', 'number', 60, 120, 3600, 'Block new trades on that symbol after a stop-loss hit. Prevents immediate revenge entries on the same bad setup. 300s = 5 min. Recommended: 300–900s (5–15 min).')}
        {field('post_sl_score_threshold', 'Min score after SL hit', 'number', 5, 70, 100, 'Require a higher score to re-enter after a stop-loss. Ensures the next entry is genuinely high conviction. Default 95 allows only the strongest setups. Recommended: 88–95.')}
      </div>

      {/* HOLD Handling */}
      {sectionTitle('HOLD Signal Handling')}
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '10px', marginBottom: '8px' }}>
        {field('hold_exit_profit_pct', 'Exit HOLD at % of TP', 'number', 5, 40, 85, 'On a HOLD signal, exit if position has reached this % of the way to TP. 40% means you take at least 40% of the expected gain. Below 40% exits too early; above 80% risks giving back most profits. Recommended: 60–75%.')}
        {field('hold_exit_minutes', 'HOLD timeout (minutes)', 'number', 1, 3, 20, 'Max minutes to stay in a position after a HOLD signal. Intraday setups rarely stay valid beyond 15–20 min without a new signal. Recommended: 5–15 min.')}
      </div>

      {/* Safety Gates */}
      {sectionTitle('Safety Gates')}
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: '10px', marginBottom: '8px' }}>
        {field('max_consecutive_losses', 'Max consecutive losses', 'number', 1, 1, 6, 'Pause auto-execution after this many back-to-back stop-losses today. Triggers the revenge cooldown below. Resets each morning at 9:10 AM. Recommended: 2–4.')}
        {field('revenge_cooldown_hours', 'Freeze after loss streak (hours)', 'number', 0.5, 0.5, 12, 'Hours to freeze auto-execution after hitting the consecutive-loss limit (Gate 9). Engine sets a timer; auto-exec stays off until the timer expires. Recommended: 1–3h.')}
        {field('max_single_trade_loss_pct', 'Max loss per trade %', 'number', 0.1, 0.5, 10, 'Skip any trade where worst-case loss would exceed this % of current balance. A pre-trade risk filter. E.g. 3% on ₹10L = refuse any trade that could lose more than ₹30,000. Recommended: 2–5%.')}
      </div>

      {/* Trend Exhaustion */}
      {sectionTitle('Trend Exhaustion (ADX > 45)')}
      <div style={{ marginBottom: '8px' }}>
        {toggle('exhaustion_exit_enabled', 'Exit & freeze when trend exhausted', 'When ON: if ADX rises above 45 (trend overextended), all open positions are closed and new entries in the same direction are blocked until ADX drops back below 45. Prevents being the last one in on an overextended move.')}
      </div>

      {/* Automation */}
      {sectionTitle('Daily Automation')}
      <div style={{ marginBottom: '8px' }}>
        {toggle('win_streak_boost_enabled', 'Win streak boost (+10% lots after 3 wins)', 'After 3 consecutive winning trades, slightly increase position size. Resets on any loss. Conservative Kelly-inspired approach — only scale when you\'re already winning.')}
      </div>
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '10px', marginBottom: '4px' }}>
        {field('daily_target_pct', 'Auto-off at daily profit %', 'number', 0.5, 0.5, 10, 'Automatically disable auto-execution for the rest of the day once today\'s profit reaches this % of balance. 2% on ₹10L = stop after +₹20,000. Avoids giving back gains. Recommended: 1–4%.')}
      </div>
      <div style={{ fontSize: 'var(--type-micro)', color: 'var(--text-muted)', marginBottom: '8px', padding: '4px 0' }}>
        When triggered: engine sets auto_execute_enabled = OFF for the rest of the day. Resets automatically at 9:10 AM next morning.
      </div>

      {/* Risk Limits */}
      {sectionTitle('Daily Risk Limits')}
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '10px', marginBottom: '8px' }}>
        {field('max_daily_loss_pct', 'Daily Loss Limit %', 'number', 0.5, 0.5, 10, 'Freeze all ALGO entries once today\'s realised losses exceed this % of balance. 3% on ₹10L = stop after -₹30,000 loss. Prevents a single bad day from wiping out a week of gains. Recommended: 2–5%.')}
        {field('max_drawdown_pct', 'Max Drawdown from Peak %', 'number', 1, 2, 25, 'Freeze all entries if balance has fallen more than this % from its all-time high. E.g. 15% = stop if balance ever falls ₹1.5L below peak on ₹10L account. Recommended: 10–20%.')}
      </div>

      {/* Expiry Day Safety */}
      {sectionTitle('Expiry Day Safety (every Thursday — NIFTY weekly expiry)')}
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '10px', marginBottom: '4px' }}>
        {field('expiry_day_lot_reduction_pct', 'Lot reduction on expiry %', 'number', 5, 0, 80, 'Reduce lot size by this % on expiry day (DTE=0) to limit gamma risk. 50% = half the normal lots. 0 = no reduction — full size even on expiry. Expiry-day premiums move much faster. Recommended: 40–60%.', true)}
        {field('expiry_day_min_score', 'Min score on expiry', 'number', 5, 0, 100, 'Require a higher signal score on expiry day (DTE=0). 0 = use the normal min_signal_score unchanged. Set 90–97 to only take very high-conviction expiry trades. Low-confidence setups on expiry day are especially risky. Recommended: 90–95.', true)}
      </div>
      <div style={{ fontSize: 'var(--type-micro)', color: 'var(--text-muted)', marginBottom: '12px', padding: '4px 0' }}>
        Both fields are optional (0 = feature disabled). Applied only on DTE=0 days — does not affect other days.
      </div>

      {fieldErrors._general && (
        <div style={{
          marginBottom: '10px', padding: '8px 10px', borderRadius: '6px',
          background: 'rgba(239,68,68,0.1)', border: '1px solid rgba(239,68,68,0.3)',
          fontSize: 'var(--type-label)', color: '#E89191',
        }}>
          {fieldErrors._general}
        </div>
      )}

      <button
        onClick={handleSave}
        disabled={saving}
        style={{
          width: '100%', padding: '8px', borderRadius: '8px', fontSize: 'var(--type-sm)', fontWeight: 600,
          cursor: saving ? 'not-allowed' : 'pointer', fontFamily: 'var(--font-mono)',
          background: saved ? 'rgba(92,214,138,0.15)' : 'rgba(255,255,255,0.07)',
          border: `1px solid ${saved ? 'rgba(92,214,138,0.3)' : 'rgba(255,255,255,0.12)'}`,
          color: saved ? '#5CD68A' : 'var(--text-primary-alt)',
        }}
      >
        {saving ? 'Saving…' : saved ? '✓ Saved' : 'Save Settings'}
      </button>
    </div>
  )
}

// ─────────────────────────────────────────────────────────────────────────────
// Main Panel
// ─────────────────────────────────────────────────────────────────────────────
const TABS = ['Positions', 'Order Book', 'History']

export default function PaperTradingPanel() {
  const account = usePaperTradingStore(s => s.account)
  const positions = usePaperTradingStore(s => s.positions)
  const config = usePaperTradingStore(s => s.config)
  const setAccount = usePaperTradingStore(s => s.setAccount)
  const setPositions = usePaperTradingStore(s => s.setPositions)
  const setOrders = usePaperTradingStore(s => s.setOrders)
  const setHistory = usePaperTradingStore(s => s.setHistory)
  const setConfig = usePaperTradingStore(s => s.setConfig)
  const historyLoaded = usePaperTradingStore(s => s.historyLoaded)
  const orders = usePaperTradingStore(s => s.orders)
  const activeSymbol = useMarketStore(s => s.symbol)

  const [tab, setTab] = useState('Positions')
  const [showForm, setShowForm] = useState(false)
  const [showSettings, setShowSettings] = useState(false)
  const [refreshing, setRefreshing] = useState(false)
  const [todayPnl, setTodayPnl] = useState(null)
  const [togglingAutoExec, setTogglingAutoExec] = useState(false)

  const refresh = useCallback(async () => {
    try {
      const [acct, posData, ordData, statsData] = await Promise.all([
        fetchPaperAccount().catch(() => null),
        fetchPaperPositions().catch(() => ({ positions: [] })),
        fetchPaperOrders().catch(() => ({ orders: [] })),
        fetchPaperStats().catch(() => null),
      ])
      if (acct) setAccount(acct)
      setPositions(posData?.positions || [])
      setOrders(ordData?.orders || [])
      if (statsData) setTodayPnl(statsData.today_pnl ?? null)
    } catch (e) {
      console.warn('[PaperTrading] refresh failed:', e)
    }
  }, [setAccount, setPositions, setOrders])

  useEffect(() => {
    refresh()
    fetchPaperConfig().then(setConfig).catch(console.warn)
  }, [refresh, setConfig])

  useEffect(() => {
    const stopPolling = pollWhileVisible(refresh, 5000)
    return stopPolling
  }, [refresh])

  // Initial load on first tab click; then keep polling while History tab is open
  useEffect(() => {
    if (tab !== 'History') return
    fetchPaperHistory().then(setHistory).catch(console.warn)
    const stopPolling = pollWhileVisible(() => fetchPaperHistory().then(setHistory).catch(console.warn), 5000)
    return stopPolling
  }, [tab, setHistory])

  const handleManualRefresh = async () => {
    setRefreshing(true)
    await refresh()
    setRefreshing(false)
  }

  const handleToggleAutoExec = async () => {
    if (!config) return
    setTogglingAutoExec(true)
    const next = !config.auto_execute_enabled
    try {
      await updatePaperConfig({ auto_execute_enabled: next })
      setConfig({ ...config, auto_execute_enabled: next })
    } catch (e) {
      console.error('[PaperTrading] toggle auto-exec failed:', e)
    } finally {
      setTogglingAutoExec(false)
    }
  }

  const handleSaveSettings = async (updates) => {
    await updatePaperConfig(updates)
    setConfig({ ...config, ...updates })
  }

  const unrealisedPnl = account?.unrealised_pnl ?? 0
  const balance = account?.virtual_balance ?? null
  const autoOn = config?.auto_execute_enabled ?? false

  // Master kill-switch (config.yaml: paper_trading_enabled) -- hides the entire panel when off.
  if (config && config.system_enabled === false) return null

  // Per-user beta access gate — hide entirely for non-redeemed users.
  if (config && config.user_has_access === false) return null

  return (
    <div className="glass-panel panel panel--standard" style={{ fontFamily: 'var(--font-mono)' }}>
      {/* ── Header ────────────────────────────────────────────────────────── */}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: '16px' }}>
        <div>
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            <div style={{ fontSize: 'var(--type-sm)', fontWeight: 700, color: '#E2E8F0', letterSpacing: '0.05em', textTransform: 'uppercase' }}>
              Paper Trading
            </div>
            {autoOn && (
              <span style={{
                fontSize: 'var(--type-micro)', fontWeight: 700, padding: '2px 6px', borderRadius: '4px',
                background: 'rgba(74,127,179,0.18)', color: 'var(--color-accent-blue)',
                border: '1px solid rgba(74,127,179,0.3)', letterSpacing: '0.06em',
                display: 'inline-flex', alignItems: 'center', gap: '3px',
              }}>
                <Zap size={8} style={{ fill: 'var(--color-accent-blue)' }} /> AUTO-EXEC ON
              </span>
            )}
          </div>
          <div style={{ fontSize: 'var(--type-label)', color: 'var(--text-muted)', marginTop: '2px' }}>
            Simulated options · paper money
          </div>
        </div>

        <div style={{ display: 'flex', gap: '6px', alignItems: 'center' }}>
          <button onClick={handleManualRefresh} disabled={refreshing} title="Refresh" aria-label="Refresh" style={{
            background: 'none', border: '1px solid rgba(255,255,255,0.08)', borderRadius: '8px',
            color: 'var(--text-muted)', cursor: 'pointer', padding: '6px',
          }}>
            <RefreshCw size={13} style={{ animation: refreshing ? 'spin 1s linear infinite' : 'none' }} />
          </button>

          <button onClick={() => setShowSettings(v => !v)} title="Settings" aria-label="Settings" style={{ minHeight: 28, minWidth: 28,
            background: showSettings ? 'rgba(255,255,255,0.08)' : 'none',
            border: '1px solid rgba(255,255,255,0.08)', borderRadius: '8px',
            color: showSettings ? '#E2E8F0' : 'var(--text-muted)', cursor: 'pointer', padding: '6px',
          }}>
            <Settings size={13} />
          </button>

          <button
            onClick={handleToggleAutoExec}
            disabled={togglingAutoExec}
            title={autoOn ? 'Disable auto-execution' : 'Enable auto-execution'}
            style={{
              display: 'flex', alignItems: 'center', gap: '6px',
              padding: '7px 12px', whiteSpace: 'nowrap', borderRadius: '8px', fontSize: 'var(--type-sm)', fontWeight: 600,
              cursor: togglingAutoExec ? 'not-allowed' : 'pointer',
              fontFamily: 'var(--font-mono)', transition: 'all 0.2s',
              background: autoOn ? 'rgba(74,127,179,0.18)' : 'rgba(255,255,255,0.04)',
              border: `1px solid ${autoOn ? 'rgba(74,127,179,0.4)' : 'rgba(255,255,255,0.1)'}`,
              color: autoOn ? 'var(--color-accent-blue)' : 'var(--text-secondary)',
            }}
          >
            {autoOn ? <Zap size={13} style={{ fill: 'var(--color-accent-blue)' }} /> : <ZapOff size={13} />}
            {autoOn ? 'Auto ON' : 'Auto OFF'}
          </button>

          <button onClick={() => setShowForm(v => !v)} style={{
            display: 'flex', alignItems: 'center', gap: '6px',
            background: showForm ? 'rgba(255,255,255,0.06)' : 'rgba(92,214,138,0.12)',
            border: `1px solid ${showForm ? 'rgba(255,255,255,0.1)' : 'rgba(92,214,138,0.3)'}`,
            borderRadius: '8px', color: showForm ? 'rgba(255,255,255,0.5)' : '#5CD68A',
            padding: '7px 12px', whiteSpace: 'nowrap', fontSize: 'var(--type-sm)', fontWeight: 600, cursor: 'pointer',
            fontFamily: 'var(--font-mono)',
          }}>
            {showForm ? <X size={13} /> : <Plus size={13} />}
            {showForm ? 'Cancel' : 'New Trade'}
          </button>
        </div>
      </div>

      {/* ── Auto Execution Status — WHY trades are allowed or blocked ────── */}
      <ExecStatusPanel />

      {/* ── Signal Diagnostics — real-time gate waterfall ─────────────────── */}
      <SignalDiagnosticPanel />

      {/* ── Settings panel ─────────────────────────────────────────────────── */}
      {showSettings && config && (
        <AutoExecSettings config={config} onSave={handleSaveSettings} />
      )}

      {/* ── Daily target reached banner ────────────────────────────────────── */}
      {!autoOn && !showSettings && config?.auto_disabled_by_target_date && (
        <div style={{
          background: 'rgba(201,180,115,0.08)', border: '1px solid rgba(201,180,115,0.25)',
          borderRadius: '10px', padding: '10px 14px', marginBottom: '14px',
          display: 'flex', justifyContent: 'space-between', alignItems: 'center',
        }}>
          <div style={{ fontSize: 'var(--type-sm)', color: 'rgba(201,180,115,0.9)' }}>
            🎯 Daily profit target reached — auto-exec resumes at 9:15 AM IST tomorrow
          </div>
          <button
            onClick={handleToggleAutoExec}
            disabled={togglingAutoExec}
            style={{
              fontSize: 'var(--type-label)', color: 'rgba(201,180,115,0.8)', background: 'none',
              border: '1px solid rgba(201,180,115,0.3)', borderRadius: '6px',
              padding: '3px 8px', cursor: 'pointer',
            }}
          >
            Enable now
          </button>
        </div>
      )}

      {/* ── Auto-exec info box ─────────────────────────────────────────────── */}
      {autoOn && !showSettings && (
        <div style={{
          background: 'rgba(74,127,179,0.08)', border: '1px solid rgba(74,127,179,0.2)',
          borderRadius: '10px', padding: '10px 14px', marginBottom: '14px',
          display: 'flex', justifyContent: 'space-between', alignItems: 'center',
        }}>
          <div style={{ fontSize: 'var(--type-sm)', color: 'var(--text-primary-alt)' }}>
            <Zap size={12} style={{ fill: 'var(--color-accent-blue)', marginRight: '4px', verticalAlign: 'middle' }} />
            Auto-executing signals ≥ <strong style={{ color: 'var(--color-accent-blue)' }}>{config?.min_signal_score ?? 70}</strong>{' '}
            · Max <strong style={{ color: 'var(--color-accent-blue)' }}>{config?.max_lots_per_order ?? 5}</strong> lots{' '}
            · <strong style={{ color: 'var(--color-accent-blue)' }}>{config?.capital_per_signal_pct ?? 5}%</strong> capital/signal
          </div>
          <button onClick={() => setShowSettings(true)} style={{ minHeight: 28,
            fontSize: 'var(--type-label)', color: 'var(--color-accent-blue)', background: 'none',
            border: 'none', cursor: 'pointer', textDecoration: 'underline',
          }}>Edit</button>
        </div>
      )}

      {/* ── Account summary cards ─────────────────────────────────────────── */}
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr 1fr', gap: '10px', marginBottom: '16px' }}>
        {[
          { label: 'Virtual Balance', value: balance != null ? '₹' + Math.round(balance).toLocaleString('en-IN') : '—', color: '#E2E8F0' },
          { label: 'Unrealised P&L', value: fmtRs(unrealisedPnl), color: pnlColor(unrealisedPnl) },
          { label: `Today Realised (${new Date().toLocaleDateString('en-IN', { day: '2-digit', month: 'short' })})`, value: todayPnl != null ? fmtRs(todayPnl) : '—', color: pnlColor(todayPnl) },
          { label: 'Open Positions', value: positions.length, color: 'var(--text-primary-alt)' },
        ].map(({ label, value, color }) => (
          <div key={label} style={{
            background: 'rgba(255,255,255,0.03)', borderRadius: '10px',
            padding: '10px 12px', border: '1px solid rgba(255,255,255,0.06)',
          }}>
            <div style={{ fontSize: 'var(--type-micro)', color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.08em', marginBottom: '4px' }}>
              {label}
            </div>
            <div style={{ fontSize: '1rem', fontWeight: 700, color }}>{value}</div>
          </div>
        ))}
      </div>

      {/* ── Trade Form ────────────────────────────────────────────────────── */}
      {showForm && (
        <div style={{
          background: 'rgba(255,255,255,0.03)', borderRadius: '12px', padding: '16px',
          border: '1px solid rgba(255,255,255,0.08)', marginBottom: '16px',
        }}>
          <TradeForm
            activeSymbol={activeSymbol}
            onSuccess={() => { setShowForm(false); refresh() }}
            onCancel={() => setShowForm(false)}
          />
        </div>
      )}

      {/* ── Tabs ──────────────────────────────────────────────────────────── */}
      <div style={{ display: 'flex', gap: '2px', marginBottom: '14px', borderBottom: '1px solid rgba(255,255,255,0.06)', paddingBottom: '0' }}>
        {TABS.map(t => (
          <button key={t} onClick={() => setTab(t)} style={{
            padding: '7px 14px', fontSize: 'var(--type-sm)', fontWeight: 600, cursor: 'pointer',
            fontFamily: 'var(--font-mono)', background: 'none',
            border: 'none', outline: 'none',
            color: tab === t ? '#E2E8F0' : 'var(--text-muted)',
            borderBottom: `2px solid ${tab === t ? 'rgba(255,255,255,0.6)' : 'transparent'}`,
            marginBottom: '-1px',
            transition: 'color 0.15s',
          }}>
            {t}
            {t === 'Order Book' && (
              <span style={{ marginLeft: '5px', fontSize: 'var(--type-micro)', color: 'var(--text-muted)' }}>
                ({orders.length})
              </span>
            )}
          </button>
        ))}
      </div>

      {/* ── Tab content ───────────────────────────────────────────────────── */}
      {tab === 'Positions' && (
        positions.length > 0 ? (
          <div>
            <div style={{
              display: 'grid', gridTemplateColumns: '1fr 0.6fr 0.7fr 0.9fr 0.7fr 0.7fr auto',
              gap: '8px', padding: '0 0 6px', borderBottom: '1px solid rgba(255,255,255,0.08)',
              fontSize: 'var(--type-micro)', color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.06em',
            }}>
              <div>Position</div><div>Entry</div><div>LTP</div><div>SL / TP</div><div>P&L%</div><div>P&L ₹</div><div />
            </div>
            {positions.map(pos => (
              <PositionRow key={pos.id} pos={pos} onClose={async (id) => {
                await closePaperPosition(id)
                refresh()
              }} />
            ))}
          </div>
        ) : (
          <div style={{ textAlign: 'center', padding: '24px 0', color: 'var(--text-muted)', fontSize: 'var(--type-sm)' }}>
            No open positions — click New Trade to start
          </div>
        )
      )}

      {tab === 'Order Book' && <PaperOrderBook onRefresh={refresh} />}
      {tab === 'History' && <PaperTradingHistory />}
    </div>
  )
}

// ─────────────────────────────────────────────────────────────────────────────
// Position row (Positions tab)
// ─────────────────────────────────────────────────────────────────────────────
function PositionRow({ pos, onClose }) {
  const [closing, setClosing] = useState(false)
  const [showCloseModal, setShowCloseModal] = useState(false)
  const doClose = async () => {
    setShowCloseModal(false)
    setClosing(true)
    try { await onClose(pos.id) } finally { setClosing(false) }
  }
  const srcColor = pos.order_source === 'ALGO' ? 'var(--color-accent-blue)' : 'rgba(255,255,255,0.4)'
  const isShort = !!pos.is_short
  return (
    <>
    <ConfirmModal
      open={showCloseModal}
      title="Close Position"
      message={`Close ${pos.symbol} ${pos.strike}${pos.option_type} at the current market price?`}
      detail="This will exit the position immediately using the live LTP."
      confirmLabel="Close Position"
      confirmDanger
      loading={closing}
      onConfirm={doClose}
      onCancel={() => setShowCloseModal(false)}
    />
    <div style={{
      display: 'grid', gridTemplateColumns: '1fr 0.6fr 0.7fr 0.9fr 0.7fr 0.7fr auto',
      gap: '8px', alignItems: 'center', padding: '8px 0',
      borderBottom: '1px solid rgba(255,255,255,0.04)', fontSize: 'var(--type-sm)',
    }}>
      <div>
        <div style={{ display: 'flex', alignItems: 'center', gap: '5px' }}>
          <span style={{
            fontSize: 'var(--type-micro)', fontWeight: 700, padding: '1px 5px', borderRadius: '4px',
            color: isShort ? 'var(--color-warning)' : 'var(--color-accent-blue)',
            background: isShort ? 'rgba(201,180,115,0.15)' : 'rgba(74,127,179,0.15)',
          }}>
            {isShort ? 'SHORT' : 'LONG'}
          </span>
          <span style={{ fontWeight: 600, color: '#E2E8F0', fontSize: 'var(--type-sm)' }}>
            {pos.symbol}{' '}
            <span style={{ color: pos.option_type === 'CE' ? 'var(--instrument-call)' : 'var(--instrument-put)' }}>
              {pos.strike}{pos.option_type}
            </span>
          </span>
          <span style={{ fontSize: 'var(--type-micro)', color: srcColor, fontWeight: 700 }}>
            {pos.order_source}
          </span>
        </div>
        <div style={{ color: 'var(--text-muted)', fontSize: 'var(--type-label)' }}>{pos.expiry} · {pos.lots}L</div>
      </div>
      <div style={{ color: 'var(--text-primary-alt)' }}>₹{pos.entry_price}</div>
      <div style={{ color: pos.current_price ? 'rgba(255,255,255,0.9)' : 'var(--text-muted)' }}>
        {pos.current_price ? `₹${pos.current_price}` : 'N/A'}
      </div>
      <div style={{ fontSize: 'var(--type-label)' }}>
        <span style={{ color: '#E89191' }}>SL {pos.stoploss || '—'}</span>
        {' / '}
        <span style={{ color: '#5CD68A' }}>TP {pos.target_price || '—'}</span>
      </div>
      <div style={{ color: pnlColor(pos.pnl_pct), fontWeight: 600 }}>{fmt(pos.pnl_pct)}%</div>
      <div style={{ color: pnlColor(pos.pnl), fontWeight: 600 }}>{fmtRs(pos.pnl)}</div>
      <button onClick={() => setShowCloseModal(true)} disabled={closing} title="Close position" aria-label="Close position" style={{ minHeight: 28, minWidth: 28, justifyContent: 'center',
        background: 'rgba(232,145,145,0.08)', border: '1px solid rgba(232,145,145,0.2)',
        borderRadius: '6px', color: '#E89191', cursor: closing ? 'not-allowed' : 'pointer',
        padding: '4px 6px', display: 'flex', alignItems: 'center',
      }}><X size={12} /></button>
    </div>
    </>
  )
}
