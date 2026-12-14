import React, { useCallback, useEffect, useState } from 'react'
import ConfirmModal from '../../../components/ui/ConfirmModal'
import { useNavigate } from 'react-router-dom'
import useAnalyticsStore from '../../../stores/analyticsStore'
import { fetchSavedStrategies, deleteStrategy } from '../../../services/analyticsApi'
import LoadingSkeleton from '../LoadingSkeleton'

const SYMBOLS = ['NIFTY', 'BANKNIFTY', 'FINNIFTY']
const FILTERS = ['ALL', ...SYMBOLS]

const labelStyle = {
  fontSize: 'var(--type-micro)', color: 'var(--text-muted)', letterSpacing: '0.08em',
  textTransform: 'uppercase', marginBottom: '0.6rem',
}

function fmtNum(v) {
  if (v === null || v === undefined) return '—'
  return typeof v === 'number' ? v.toLocaleString('en-IN', { maximumFractionDigits: 2 }) : v
}

function fmtDate(iso) {
  if (!iso) return '—'
  try {
    return new Date(iso).toLocaleString('en-IN', {
      day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit',
    })
  } catch {
    return iso
  }
}

function legsSummary(legs) {
  if (!Array.isArray(legs) || legs.length === 0) return 'No legs'
  return legs.map(l => `${l.side} ${l.strike} ${l.option_type}`).join(', ')
}

function DraftCard({ draft, onReopen, onDelete }) {
  const [expanded, setExpanded] = useState(false)
  const [showDeleteModal, setShowDeleteModal] = useState(false)
  const legs = draft.legs || []
  const maxProfit = draft.max_profit
  const maxLoss = draft.max_loss
  const breakevens = draft.breakeven || draft.breakevens || []

  return (
    <div className="glass-panel panel panel--compact">
      <ConfirmModal
        open={showDeleteModal}
        title="Delete Strategy"
        message={`Delete saved strategy "${draft.name || 'Untitled Strategy'}"?`}
        detail="This action cannot be undone."
        confirmLabel="Delete"
        confirmDanger
        onConfirm={() => { setShowDeleteModal(false); onDelete(draft.id, draft.name) }}
        onCancel={() => setShowDeleteModal(false)}
      />
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '0.5rem' }}>
        <div
          style={{ display: 'flex', flexDirection: 'column', gap: '0.3rem', cursor: 'pointer', flex: 1, minWidth: 0 }}
          onClick={() => setExpanded(x => !x)}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
            <span style={{ fontSize: 'var(--type-label)', color: 'var(--text-muted)' }}>{expanded ? '▾' : '▸'}</span>
            <span style={{ fontSize: 'var(--type-body)', fontWeight: 700, color: '#E2E8F0' }}>{draft.name || 'Untitled Strategy'}</span>
            <span style={{
              fontSize: 'var(--type-micro)', fontFamily: 'var(--font-mono)', color: 'var(--color-warning)',
              background: 'rgba(201,180,115,0.1)', border: '1px solid rgba(201,180,115,0.3)',
              borderRadius: '4px', padding: '0.1rem 0.4rem',
            }}>
              {draft.symbol}
            </span>
            <span style={{ fontSize: 'var(--type-micro)', color: 'var(--text-muted)' }}>{fmtDate(draft.created_at)}</span>
          </div>
          <div style={{ fontFamily: 'var(--font-mono)', fontSize: 'var(--type-label)', color: '#94A3B8' }}>
            {legsSummary(legs)}
          </div>
        </div>
        <div style={{ display: 'flex', gap: '0.4rem', flexShrink: 0 }}>
          <button
            onClick={() => onReopen(draft)}
            style={{
              fontSize: 'var(--type-micro)', padding: '0.3rem 0.6rem', borderRadius: '6px',
              background: 'rgba(74,127,179,0.18)', border: '1px solid rgba(74,127,179,0.4)',
              color: 'var(--color-accent-blue)', cursor: 'pointer', fontFamily: 'var(--font-mono)', whiteSpace: 'nowrap',
            }}
          >
            Reopen in Builder
          </button>
          <button
            onClick={() => setShowDeleteModal(true)}
            style={{
              fontSize: 'var(--type-micro)', padding: '0.3rem 0.6rem', borderRadius: '6px',
              background: 'rgba(232,145,145,0.10)', border: '1px solid rgba(232,145,145,0.22)',
              color: 'var(--color-negative)', cursor: 'pointer', fontFamily: 'var(--font-mono)', whiteSpace: 'nowrap',
            }}
          >
            Delete
          </button>
        </div>
      </div>

      <div style={{
        display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(120px, 1fr))', gap: '0.5rem',
        marginTop: '0.75rem', paddingTop: '0.75rem', borderTop: '1px solid rgba(255,255,255,0.06)',
      }}>
        <div>
          <div style={{ fontSize: 'var(--type-label)', color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.06em' }}>Max Profit</div>
          <div style={{ fontFamily: 'var(--font-mono)', fontSize: 'var(--type-sm)', color: 'var(--signal-bullish)', fontWeight: 700 }}>
            {maxProfit === null || maxProfit === undefined ? 'Unlimited' : fmtNum(maxProfit)}
          </div>
        </div>
        <div>
          <div style={{ fontSize: 'var(--type-label)', color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.06em' }}>Max Loss</div>
          <div style={{ fontFamily: 'var(--font-mono)', fontSize: 'var(--type-sm)', color: 'var(--signal-bearish)', fontWeight: 700 }}>
            {maxLoss === null || maxLoss === undefined ? 'Unlimited' : fmtNum(maxLoss)}
          </div>
        </div>
        <div>
          <div style={{ fontSize: 'var(--type-label)', color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.06em' }}>Breakeven</div>
          <div style={{ fontFamily: 'var(--font-mono)', fontSize: 'var(--type-sm)', color: '#E2E8F0' }}>
            {breakevens.length ? breakevens.map(fmtNum).join(', ') : '—'}
          </div>
        </div>
        <div>
          <div style={{ fontSize: 'var(--type-label)', color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.06em' }}>Margin (est.)</div>
          <div style={{ fontFamily: 'var(--font-mono)', fontSize: 'var(--type-sm)', color: '#E2E8F0' }}>
            {fmtNum(draft.margin_required)}
          </div>
        </div>
      </div>

      {expanded && (
        <div style={{ marginTop: '0.75rem', display: 'flex', flexDirection: 'column', gap: '0.3rem' }}>
          {legs.map((leg, i) => (
            <div key={i} style={{
              display: 'grid', gridTemplateColumns: '70px 60px 90px 70px 90px', gap: '0.5rem', alignItems: 'center',
              padding: '0.35rem 0.5rem', borderRadius: '6px', background: 'rgba(255,255,255,0.02)',
              fontFamily: 'var(--font-mono)', fontSize: 'var(--type-label)',
            }}>
              <span style={{ color: leg.side === 'BUY' ? 'var(--signal-bullish)' : 'var(--signal-bearish)', fontWeight: 700 }}>{leg.side}</span>
              <span style={{ color: '#E2E8F0' }}>{leg.option_type}</span>
              <span style={{ color: '#E2E8F0' }}>Strike {fmtNum(leg.strike)}</span>
              <span style={{ color: '#94A3B8' }}>Qty {fmtNum(leg.quantity)}</span>
              <span style={{ color: '#94A3B8' }}>Prem {fmtNum(leg.premium)}</span>
            </div>
          ))}
          {legs.length === 0 && (
            <div style={{ color: 'var(--text-muted)', fontSize: 'var(--type-label)', textAlign: 'center', padding: '0.5rem' }}>
              No legs recorded for this strategy.
            </div>
          )}
        </div>
      )}
    </div>
  )
}

export default function DraftsSection() {
  const [drafts, setDrafts] = useState(null)
  const [filter, setFilter] = useState('ALL')
  const setError = useAnalyticsStore(s => s.setError)
  const navigate = useNavigate()

  // Drafts are user-saved strategies — they don't change unless the user acts
  // on them here or in the Strategy Builder, so we fetch once on mount (plus
  // a manual refresh button) rather than polling aggressively like live
  // market data sections do.
  const refresh = useCallback(async () => {
    try {
      const res = await fetchSavedStrategies()
      setDrafts(res.strategies || [])
      setError(null)
    } catch (e) {
      setError(e.message)
    }
  }, [setError])

  useEffect(() => { refresh() }, [refresh])

  const handleReopen = (draft) => {
    navigate('/analytics/strategy-builder', {
      state: { wizardImport: draft.legs, wizardName: draft.name, symbol: draft.symbol },
    })
  }

  const handleDelete = async (id, name) => {
    try {
      await deleteStrategy(id)
      setError(null)
      refresh()
    } catch (e) {
      setError(e.message)
    }
  }

  if (!drafts) return <LoadingSkeleton label="My Drafts" />

  const visible = filter === 'ALL' ? drafts : drafts.filter(d => d.symbol === filter)

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '0.6rem' }}>
      <div className="glass-panel panel panel--compact" style={{display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.5rem'}}>
        <div>
          <div style={labelStyle}>My Drafts</div>
          <div style={{ display: 'flex', gap: '0.4rem' }}>
            {FILTERS.map(f => (
              <button
                key={f}
                onClick={() => setFilter(f)}
                style={{
                  fontSize: 'var(--type-label)', padding: '0.3rem 0.65rem', borderRadius: '6px',
                  background: filter === f ? 'rgba(74,127,179,0.18)' : 'rgba(255,255,255,0.03)',
                  border: filter === f ? '1px solid rgba(74,127,179,0.4)' : '1px solid var(--color-border)',
                  color: filter === f ? 'var(--color-accent-blue)' : '#94A3B8',
                  cursor: 'pointer', fontFamily: 'var(--font-mono)',
                }}
              >
                {f === 'ALL' ? 'All' : f}
              </button>
            ))}
          </div>
        </div>
        <button
          onClick={refresh}
          style={{
            fontSize: 'var(--type-label)', padding: '0.35rem 0.8rem', borderRadius: '6px',
            background: 'rgba(255,255,255,0.03)', border: '1px solid var(--color-border)',
            color: '#94A3B8', cursor: 'pointer', fontFamily: 'var(--font-mono)',
          }}
        >
          Refresh
        </button>
      </div>

      {visible.length === 0 && (
        <div className="glass-panel panel panel--spacious" style={{textAlign: 'center', color: 'var(--text-muted)', fontSize: 'var(--type-sm)'}}>
          No saved strategies yet — build one in the Strategy Builder and save it to see it here.
        </div>
      )}

      {visible.map(draft => (
        <DraftCard key={draft.id} draft={draft} onReopen={handleReopen} onDelete={handleDelete} />
      ))}
    </div>
  )
}
