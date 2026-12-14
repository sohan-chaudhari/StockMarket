import React, { useRef, useState } from 'react'
import { ChevronDown, ChevronUp, Settings } from 'lucide-react'
import useMarketStore from '../../stores/marketStore'
import { selectDecayRows } from './decaySelection'

export function TuesdayDecayProjector({ status: _status }) {
  const storeStatus = useMarketStore()
  const status = _status?.nifty !== undefined ? _status : storeStatus
  const [showAdvanced, setShowAdvanced] = useState(false)
  const [filters, setFilters] = useState({
    itm_threshold: 'itm_20',
    decay_threshold: 'all',
  })

  const projectionData = status?.tuesday_decay_projection
  // 2026-11-03: hooks must run before the early return.
  const selectionRef = useRef({ sig: null, keys: [] })
  if (!projectionData) return null
  const hasData = projectionData.all_projections && projectionData.all_projections.length > 0

  // Stable selection (A+B): rank by the server-computed selling score — never by
  // a value the websocket patches — and carry the shown set across renders so a
  // row only enters/leaves when it clearly wins (margin) or stops being eligible.
  const filterSig = `${filters.itm_threshold}|${filters.decay_threshold}`
  const prevKeys = selectionRef.current.sig === filterSig ? selectionRef.current.keys : []
  const selection = selectDecayRows(
    projectionData.all_projections || [], filters, prevKeys, 5,
  )
  selectionRef.current = { sig: filterSig, keys: selection.keys }

  const isUsingDefaults = filters.itm_threshold === 'itm_20' && filters.decay_threshold === 'all'

  const resetToDefaults = () => setFilters({ itm_threshold: 'itm_20', decay_threshold: 'all' })

  const opportunities = hasData ? selection.rows : []
  const filterLabels = (() => {
    const labels = []
    if (filters.itm_threshold === 'itm_20') labels.push('Convexity Depth <20%')
    else if (filters.itm_threshold === 'itm_50') labels.push('Convexity Depth <50%')
    else labels.push('All Convexity')
    if (filters.decay_threshold === 'decay_60') labels.push('Compression >60%')
    else if (filters.decay_threshold === 'decay_80') labels.push('Compression >80%')
    return labels
  })()

  const ratingColors = {
    'EXCELLENT_SELL': 'var(--color-accent)',
    'GOOD_SELL': 'var(--color-accent-blue)',
    'MODERATE_SELL': 'var(--color-warning)',
    'RISKY': 'var(--signal-bearish)',
    'AVOID': 'var(--text-muted)'
  }
  const ratingLabels = {
    'EXCELLENT_SELL': 'Better',
    'GOOD_SELL': 'Elevated Compression',
    'MODERATE_SELL': 'Moderate Compression',
    'RISKY': 'Strong Compression',
    'AVOID': 'Low Compression'
  }

  return (
    <div className="institutional-surface" style={{ padding: '0.75rem', marginBottom: '0.6rem' }}>
      {/* Header */}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.6rem' }}>
        <div style={{ fontSize: 'var(--type-micro)', color: 'var(--text-muted)', fontWeight: 500, textTransform: 'uppercase', letterSpacing: '0.06em', display: 'flex', alignItems: 'center', gap: '0.4rem' }}>
          <Settings size={13} color="var(--color-warning)" />
          Time Decay Intelligence
          {hasData && (
            <span style={{ fontSize: 'var(--type-micro)', color: 'var(--text-muted)', marginLeft: '0.3rem' }}>
              Exp {projectionData.expiry_date} · {projectionData.total_strikes_analyzed} strikes
              {projectionData.generated_at ? (() => {
                const t = new Date(projectionData.generated_at)
                const hh = t.toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit', hour12: false })
                return ` · selection ${hh} · premiums live`
              })() : ' · premiums live'}
            </span>
          )}
        </div>
        <div style={{ display: 'flex', gap: '0.3rem', alignItems: 'center' }}>
          {hasData && (
            <button onClick={() => setShowAdvanced(!showAdvanced)}
              style={{
                background: 'rgba(201,180,115,0.08)', border: '1px solid rgba(201,180,115,0.15)',
                color: 'var(--color-warning)', borderRadius: '4px', padding: '0.2rem 0.4rem',
                cursor: 'pointer', fontSize: 'var(--type-micro)', fontWeight: 600,
                display: 'flex', alignItems: 'center', gap: '0.2rem', fontFamily: "'Inter', sans-serif"
              }}>
              <Settings size={10} />
              {showAdvanced ? 'Hide' : 'Filters'}
              {showAdvanced ? <ChevronUp size={10} /> : <ChevronDown size={10} />}
            </button>
          )}
        </div>
      </div>

      {/* Empty state */}
      {!hasData && (
        <div style={{ textAlign: 'center', padding: '1.5rem 0', color: 'var(--text-muted)', fontSize: 'var(--type-micro)' }}>
          No decay projection data available
        </div>
      )}

      {/* Active filter labels */}
      {hasData && !isUsingDefaults && (
        <div style={{ marginBottom: '0.5rem', display: 'flex', gap: '0.3rem', flexWrap: 'wrap', alignItems: 'center' }}>
          {filterLabels.map((label, idx) => (
            <span key={idx} style={{
              fontSize: 'var(--type-micro)', background: 'rgba(123,168,208,0.08)', color: 'var(--color-accent-blue)',
              borderRadius: '4px', padding: '0.15rem 0.4rem', fontWeight: 600
            }}>
              {label}
            </span>
          ))}
          <button onClick={resetToDefaults}
            style={{
              fontSize: 'var(--type-micro)', background: 'transparent', color: 'var(--color-warning)',
              border: '1px solid rgba(201,180,115,0.3)', borderRadius: '4px',
              padding: '0.1rem 0.35rem', cursor: 'pointer', fontWeight: 600
            }}>
            Clear Filters
          </button>
        </div>
      )}

      {/* Advanced Filters */}
      {hasData && showAdvanced && (
        <div style={{
          background: 'rgba(123,168,208,0.03)', border: '1px solid rgba(123,168,208,0.08)',
          borderRadius: '8px', padding: '0.6rem', marginBottom: '0.6rem'
        }}>
          <div style={{ marginBottom: '0.5rem' }}>
            <div style={{ fontSize: 'var(--type-micro)', color: 'var(--text-muted)', fontWeight: 500, textTransform: 'uppercase', letterSpacing: '0.04em', marginBottom: '0.3rem' }}>
              Convexity Depth
            </div>
            <div style={{ display: 'flex', gap: '0.5rem' }}>
              {[
                { value: 'itm_20', label: 'Convexity Depth <20%' },
                { value: 'itm_50', label: 'Convexity Depth <50%' },
                { value: 'all', label: 'All Convexity' },
              ].map(opt => (
                <label key={opt.value} style={{ display: 'flex', alignItems: 'center', gap: '0.3rem', cursor: 'pointer', fontSize: 'var(--type-micro)', color: '#94A3B8' }}>
                  <input type="radio" checked={filters.itm_threshold === opt.value}
                    onChange={() => setFilters(prev => ({ ...prev, itm_threshold: opt.value }))} style={{ cursor: 'pointer' }} />
                  {opt.label}
                </label>
              ))}
            </div>
          </div>
          <div style={{ marginBottom: '0.3rem' }}>
            <div style={{ fontSize: 'var(--type-micro)', color: 'var(--text-muted)', fontWeight: 500, textTransform: 'uppercase', letterSpacing: '0.04em', marginBottom: '0.3rem' }}>
              Compression Threshold
            </div>
            <div style={{ display: 'flex', gap: '0.5rem' }}>
              {[
                { value: 'all', label: 'All Compression' },
                { value: 'decay_60', label: 'Compression >60%' },
                { value: 'decay_80', label: 'Compression >80%' },
              ].map(opt => (
                <label key={opt.value} style={{ display: 'flex', alignItems: 'center', gap: '0.3rem', cursor: 'pointer', fontSize: 'var(--type-micro)', color: '#94A3B8' }}>
                  <input type="radio" checked={filters.decay_threshold === opt.value}
                    onChange={() => setFilters(prev => ({ ...prev, decay_threshold: opt.value }))} style={{ cursor: 'pointer' }} />
                  {opt.label}
                </label>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* Table */}
      {hasData && opportunities.length > 0 && (
        <div style={{ overflowX: 'auto', marginBottom: '0.5rem' }}>
          <table style={{
            width: '100%', borderCollapse: 'collapse',
            fontFamily: "var(--font-mono)", fontSize: 'var(--type-sm)', fontVariantNumeric: 'tabular-nums'
          }}>
            <thead>
              <tr style={{ borderBottom: '1px solid rgba(255,255,255,0.04)' }}>
                <th style={{ textAlign: 'left', padding: '0.3rem 0.4rem', color: 'var(--text-muted)', fontWeight: 500, fontSize: 'var(--type-sm)', textTransform: 'uppercase', letterSpacing: '0.04em' }}>Convexity Node</th>
                <th style={{ textAlign: 'right', padding: '0.3rem 0.4rem', color: 'var(--text-muted)', fontWeight: 500, fontSize: 'var(--type-sm)', textTransform: 'uppercase', letterSpacing: '0.04em' }}>Premium Value</th>
                <th style={{ textAlign: 'right', padding: '0.3rem 0.4rem', color: 'var(--text-muted)', fontWeight: 500, fontSize: 'var(--type-sm)', textTransform: 'uppercase', letterSpacing: '0.04em' }}>Projected Premium</th>
                <th style={{ textAlign: 'right', padding: '0.3rem 0.4rem', color: 'var(--color-accent-blue)', fontWeight: 600, fontSize: 'var(--type-sm)', textTransform: 'uppercase', letterSpacing: '0.04em' }}>Compression Rate</th>
                <th style={{ textAlign: 'right', padding: '0.3rem 0.4rem', color: 'var(--text-muted)', fontWeight: 500, fontSize: 'var(--type-sm)', textTransform: 'uppercase', letterSpacing: '0.04em' }}>Retention Efficiency</th>
                <th style={{ textAlign: 'right', padding: '0.3rem 0.4rem', color: 'var(--text-muted)', fontWeight: 500, fontSize: 'var(--type-sm)', textTransform: 'uppercase', letterSpacing: '0.04em' }}>Structural Score</th>
                <th style={{ textAlign: 'right', padding: '0.3rem 0.4rem', color: 'var(--text-muted)', fontWeight: 500, fontSize: 'var(--type-sm)', textTransform: 'uppercase', letterSpacing: '0.04em' }}>Compression Profile</th>
              </tr>
            </thead>
            <tbody>
              {opportunities.map((opp, idx) => {
                const rc = ratingColors[opp.recommendation] || 'var(--text-muted)'
                const decayBg = opp.decay_pct >= 75 ? 'rgba(74,127,179,0.04)' : opp.decay_pct >= 50 ? 'rgba(201,180,115,0.03)' : 'transparent'
                const strikeColor = opp.option_type === 'CE' ? 'var(--instrument-call)' : 'var(--instrument-put)'
                return (
                  <tr key={idx} style={{ background: decayBg, borderBottom: '1px solid rgba(255,255,255,0.02)' }}>
                    <td style={{ padding: '0.3rem 0.4rem', fontWeight: 600, color: strikeColor }}>
                      {opp.strike} <span style={{ fontSize: 'var(--type-label)' }}>{opp.option_type}</span>
                    </td>
                    <td style={{ padding: '0.3rem 0.4rem', textAlign: 'right', color: '#E2E8F0' }}>₹{opp.current_premium?.toFixed(1)}</td>
                    <td style={{ padding: '0.3rem 0.4rem', textAlign: 'right', color: 'var(--color-warning)', fontWeight: 600 }}>₹{opp.tuesday_premium?.toFixed(1)}</td>
                    <td style={{ padding: '0.3rem 0.4rem', textAlign: 'right', color: opp.decay_pct >= 75 ? 'var(--color-accent-blue)' : 'var(--color-warning)', fontWeight: 700 }}>
                      {opp.decay_pct?.toFixed(1)}%
                    </td>
                    <td style={{ padding: '0.3rem 0.4rem', textAlign: 'right', color: opp.prob_itm <= 20 ? 'var(--color-accent-blue)' : 'var(--color-warning)' }}>
                      {opp.prob_itm?.toFixed(1)}%
                    </td>
                    <td style={{ padding: '0.3rem 0.4rem', textAlign: 'right', fontWeight: 600, color: '#E2E8F0' }}>{opp.selling_score}</td>
                    <td style={{ padding: '0.3rem 0.4rem', textAlign: 'right', fontWeight: 600, color: rc }}>{ratingLabels[opp.recommendation] || opp.recommendation}</td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      )}

      {/* Footer note */}
      {hasData && (
        <div style={{
          padding: '0.4rem 0.5rem', background: 'rgba(201,180,115,0.03)',
          border: '1px solid rgba(201,180,115,0.08)', borderRadius: '6px',
          fontSize: 'var(--type-micro)', color: '#94A3B8', lineHeight: '1.5'
        }}>
          ATM convexity structures with elevated premium compression characteristics under current volatility conditions.
        </div>
      )}
    </div>
  )
}
