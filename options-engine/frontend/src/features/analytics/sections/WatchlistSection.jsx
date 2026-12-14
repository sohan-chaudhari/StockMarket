import React, { useCallback, useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import useAnalyticsStore from '../../../stores/analyticsStore'
import useMarketStore from '../../../stores/marketStore'
import { pollWhileVisible } from '../../../utils/pollWhileVisible'
import {
  fetchWatchlists,
  createWatchlist,
  deleteWatchlist,
  addWatchlistItem,
  deleteWatchlistItem,
} from '../../../services/analyticsApi'
import LoadingSkeleton from '../LoadingSkeleton'

const SYMBOLS = ['NIFTY', 'BANKNIFTY', 'FINNIFTY']

const labelStyle = {
  fontSize: 'var(--type-micro)', color: 'var(--text-muted)', letterSpacing: '0.08em',
  textTransform: 'uppercase', marginBottom: '0.6rem',
}

const inputStyle = {
  fontSize: 'var(--type-label)', padding: '0.3rem 0.5rem', borderRadius: '4px',
  background: 'var(--color-bg-primary)', border: '1px solid var(--color-border)', color: '#E2E8F0',
}
const selectStyle = { ...inputStyle }

function fmtNum(v) {
  if (v === null || v === undefined) return '—'
  return typeof v === 'number' ? v.toLocaleString('en-IN') : v
}

function ItemRow({ item, onDelete }) {
  const isOption = item.kind === 'OPTION'
  const notFound = isOption && item.found === false
  const navigate = useNavigate()
  const setSymbol = useMarketStore(s => s.setSymbol)

  const handleJump = () => {
    setSymbol(item.symbol)
    navigate('/analytics/chain')
  }

  return (
    <div style={{
      display: 'grid', gridTemplateColumns: '110px 90px 90px 90px 100px 1fr 28px',
      gap: '0.5rem', alignItems: 'center', padding: '0.4rem 0.5rem', borderRadius: '6px',
      background: 'rgba(255,255,255,0.02)',
    }}>
      <span
        onClick={handleJump}
        title={`Jump to ${item.symbol} chain analytics`}
        style={{ fontFamily: 'var(--font-mono)', fontSize: 'var(--type-label)', color: '#E2E8F0', fontWeight: 700, cursor: 'pointer', textDecoration: 'underline dotted' }}
      >
        {item.symbol}
      </span>
      <span style={{ fontFamily: 'var(--font-mono)', fontSize: 'var(--type-label)', color: '#94A3B8' }}>
        {isOption ? `${item.strike} ${item.option_type}` : 'Index'}
      </span>
      <span style={{ fontFamily: 'var(--font-mono)', fontSize: 'var(--type-label)', color: '#E2E8F0' }}>
        LTP {notFound ? '—' : fmtNum(item.ltp)}
      </span>
      <span style={{ fontFamily: 'var(--font-mono)', fontSize: 'var(--type-label)', color: '#E2E8F0' }}>
        {isOption ? `OI ${notFound ? '—' : fmtNum(item.oi)}` : ''}
      </span>
      <span style={{ fontFamily: 'var(--font-mono)', fontSize: 'var(--type-label)', color: item.oi_change >= 0 ? 'var(--signal-bullish)' : 'var(--signal-bearish)' }}>
        {isOption && !notFound && item.oi_change !== undefined ? `ΔOI ${item.oi_change >= 0 ? '+' : ''}${fmtNum(item.oi_change)}` : ''}
      </span>
      <span style={{ fontSize: 'var(--type-micro)', color: 'var(--text-muted)' }}>
        {item.label || ''}{notFound ? ' (not in live chain)' : ''}
      </span>
      <button
        onClick={() => onDelete(item.id)}
        title="Remove item"
        style={{
          background: 'none', border: 'none', color: 'var(--signal-bearish)', cursor: 'pointer',
          fontSize: 'var(--type-sm)', padding: '0 0.3rem',
        }}
      >
        ✕
      </button>
    </div>
  )
}

function AddItemForm({ watchlistId, onAdded, setError }) {
  const [symbol, setSymbol] = useState('NIFTY')
  const [isOption, setIsOption] = useState(false)
  const [strike, setStrike] = useState('')
  const [optionType, setOptionType] = useState('CE')
  const [label, setLabel] = useState('')
  const [busy, setBusy] = useState(false)

  const submit = async (e) => {
    e.preventDefault()
    setBusy(true)
    try {
      const body = { symbol, label: label || undefined }
      if (isOption) {
        if (!strike) throw new Error('Strike is required for an option item')
        body.strike = Number(strike)
        body.option_type = optionType
      }
      await addWatchlistItem(watchlistId, body)
      setStrike('')
      setLabel('')
      setError(null)
      onAdded()
    } catch (e2) {
      setError(e2.message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <form onSubmit={submit} style={{ display: 'flex', gap: '0.4rem', flexWrap: 'wrap', alignItems: 'center', marginTop: '0.5rem' }}>
      <select value={symbol} onChange={e => setSymbol(e.target.value)} style={selectStyle}>
        {SYMBOLS.map(s => <option key={s} value={s}>{s}</option>)}
      </select>
      <label style={{ fontSize: 'var(--type-micro)', color: '#94A3B8', display: 'flex', alignItems: 'center', gap: '0.25rem' }}>
        <input type="checkbox" checked={isOption} onChange={e => setIsOption(e.target.checked)} />
        Option
      </label>
      {isOption && (
        <>
          <input
            placeholder="Strike" value={strike} onChange={e => setStrike(e.target.value)}
            style={{ ...inputStyle, width: '80px' }} type="number"
          />
          <select value={optionType} onChange={e => setOptionType(e.target.value)} style={selectStyle}>
            <option value="CE">CE</option>
            <option value="PE">PE</option>
          </select>
        </>
      )}
      <input
        placeholder="Label (optional)" value={label} onChange={e => setLabel(e.target.value)}
        style={{ ...inputStyle, width: '140px' }}
      />
      <button
        type="submit" disabled={busy}
        style={{
          fontSize: 'var(--type-label)', padding: '0.3rem 0.7rem', borderRadius: '6px',
          background: 'rgba(74,127,179,0.18)', border: '1px solid rgba(74,127,179,0.4)',
          color: 'var(--color-accent-blue)', cursor: busy ? 'default' : 'pointer', fontFamily: 'var(--font-mono)',
        }}
      >
        Add Item
      </button>
    </form>
  )
}

function WatchlistCard({ watchlist, onRefresh, setError }) {
  const [expanded, setExpanded] = useState(true)
  const [confirmingDelete, setConfirmingDelete] = useState(false)

  const handleDeleteWatchlist = async () => {
    try {
      await deleteWatchlist(watchlist.id)
      setError(null)
      onRefresh()
    } catch (e) {
      setError(e.message)
    } finally {
      setConfirmingDelete(false)
    }
  }

  const handleDeleteItem = async (itemId) => {
    try {
      await deleteWatchlistItem(itemId)
      setError(null)
      onRefresh()
    } catch (e) {
      setError(e.message)
    }
  }

  const items = watchlist.items || []

  return (
    <div className="glass-panel panel panel--compact">
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
        <div
          style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', cursor: 'pointer' }}
          onClick={() => setExpanded(x => !x)}
        >
          <span style={{ fontSize: 'var(--type-label)', color: 'var(--text-muted)' }}>{expanded ? '▾' : '▸'}</span>
          <span style={{ fontSize: 'var(--type-body)', fontWeight: 700, color: '#E2E8F0' }}>{watchlist.name}</span>
          <span style={{ fontSize: 'var(--type-micro)', color: 'var(--text-muted)' }}>
            {items.length} item{items.length === 1 ? '' : 's'}
          </span>
        </div>
        {confirmingDelete ? (
          <div style={{ display: 'flex', gap: '0.35rem', alignItems: 'center' }}>
            <span style={{ fontSize: 'var(--type-micro)', color: 'var(--color-negative)' }}>Delete "{watchlist.name}"?</span>
            <button
              onClick={handleDeleteWatchlist}
              style={{
                fontSize: 'var(--type-micro)', padding: '0.3rem 0.6rem', borderRadius: '6px',
                background: 'rgba(232,145,145,0.22)', border: '1px solid rgba(232,145,145,0.30)',
                color: 'var(--color-negative)', cursor: 'pointer', fontFamily: 'var(--font-mono)', fontWeight: 700,
              }}
            >
              Confirm
            </button>
            <button
              onClick={() => setConfirmingDelete(false)}
              style={{
                fontSize: 'var(--type-micro)', padding: '0.3rem 0.6rem', borderRadius: '6px',
                background: 'rgba(255,255,255,0.04)', border: '1px solid rgba(255,255,255,0.1)',
                color: 'var(--text-secondary)', cursor: 'pointer', fontFamily: 'var(--font-mono)',
              }}
            >
              Cancel
            </button>
          </div>
        ) : (
          <button
            onClick={() => setConfirmingDelete(true)}
            style={{
              fontSize: 'var(--type-micro)', padding: '0.3rem 0.6rem', borderRadius: '6px',
              background: 'rgba(232,145,145,0.10)', border: '1px solid rgba(232,145,145,0.22)',
              color: 'var(--color-negative)', cursor: 'pointer', fontFamily: 'var(--font-mono)',
            }}
          >
            Delete Watchlist
          </button>
        )}
      </div>

      {expanded && (
        <div style={{ marginTop: '0.75rem' }}>
          <div style={{ display: 'flex', flexDirection: 'column', gap: '0.3rem' }}>
            {items.map(item => (
              <ItemRow key={item.id} item={item} onDelete={handleDeleteItem} />
            ))}
            {items.length === 0 && (
              <div style={{ color: 'var(--text-muted)', fontSize: 'var(--type-label)', textAlign: 'center', padding: '0.75rem' }}>
                No items yet — add a symbol or strike below.
              </div>
            )}
          </div>
          <AddItemForm watchlistId={watchlist.id} onAdded={onRefresh} setError={setError} />
        </div>
      )}
    </div>
  )
}

export default function WatchlistSection() {
  const [data, setData] = useState(null)
  const [newName, setNewName] = useState('')
  const [creating, setCreating] = useState(false)
  const setError = useAnalyticsStore(s => s.setError)

  const refresh = useCallback(async () => {
    try {
      const res = await fetchWatchlists()
      setData(res)
      setError(null)
    } catch (e) {
      setError(e.message)
    }
  }, [setError])

  useEffect(() => {
    refresh()
    const stop = pollWhileVisible(refresh, 7000)
    return stop
  }, [refresh])

  const handleCreate = async (e) => {
    e.preventDefault()
    if (!newName.trim()) return
    setCreating(true)
    try {
      await createWatchlist(newName.trim())
      setNewName('')
      setError(null)
      refresh()
    } catch (e2) {
      setError(e2.message)
    } finally {
      setCreating(false)
    }
  }

  if (!data) return <LoadingSkeleton label="Watchlists" />

  const watchlists = data.watchlists || []

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '0.6rem' }}>
      <div className="glass-panel panel panel--compact">
        <div style={labelStyle}>New Watchlist</div>
        <form onSubmit={handleCreate} style={{ display: 'flex', gap: '0.4rem', alignItems: 'center' }}>
          <input
            placeholder="Watchlist name" value={newName} onChange={e => setNewName(e.target.value)}
            style={{ ...inputStyle, width: '220px' }}
          />
          <button
            type="submit" disabled={creating || !newName.trim()}
            style={{
              fontSize: 'var(--type-label)', padding: '0.35rem 0.8rem', borderRadius: '6px',
              background: 'rgba(74,127,179,0.18)', border: '1px solid rgba(74,127,179,0.4)',
              color: 'var(--color-accent-blue)', cursor: creating ? 'default' : 'pointer', fontFamily: 'var(--font-mono)',
            }}
          >
            Create
          </button>
        </form>
      </div>

      {watchlists.length === 0 && (
        <div className="glass-panel panel panel--spacious" style={{textAlign: 'center', color: 'var(--text-muted)', fontSize: 'var(--type-sm)'}}>
          No watchlists yet — create one to track strikes and indices.
        </div>
      )}

      {watchlists.map(wl => (
        <WatchlistCard key={wl.id} watchlist={wl} onRefresh={refresh} setError={setError} />
      ))}
    </div>
  )
}
