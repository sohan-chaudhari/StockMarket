import React from 'react'
import { Database } from 'lucide-react'

const signalLabelMap = {
  'BUY_CE':  { label: 'Pos. Convexity', color: 'var(--color-accent-blue)' },
  'BUY_PE':  { label: 'Dn. Convexity',  color: 'var(--color-accent-blue)' },
  'THETA_CE': { label: 'Theta Harvest', color: '#F97316' },
  'THETA_PE': { label: 'Theta Harvest', color: '#F97316' },
  'SELL_CE': { label: 'Theta Harvest', color: '#F97316' },
  'SELL_PE': { label: 'Theta Harvest', color: '#F97316' },
}

function getSignalMeta(dir) {
  if (!dir) return null
  const exact = signalLabelMap[dir]
  if (exact) return exact
  if (dir === 'BUY')  return { label: 'Positive', color: 'var(--signal-bullish)' }
  if (dir === 'SELL') return { label: 'Negative', color: 'var(--signal-bearish)' }
  return { label: dir, color: '#94A3B8' }
}

function getScoreColor(score) {
  if (score >= 70) return 'var(--color-accent-blue)'
  if (score >= 40) return 'var(--color-warning)'
  return 'var(--text-muted)'
}

export default function Archive({ dbHistory, archiveLoading }) {
  return (
    <div className="glass-panel">
      {/* h2, not h3: on the archive route this panel title sits directly under the
          page's single <h1> (the header lockup), and an h1 -> h3 jump is a skipped
          heading level. It only surfaced once SH-07 stopped rendering the dashboard
          behind this page. */}
      <h2 style={{ margin: '0 0 0.75rem 0', display: 'flex', alignItems: 'center', gap: '0.5rem', fontSize: 'var(--type-label)', fontWeight: 600, letterSpacing: '0.04em', textTransform: 'uppercase', color: 'var(--text-secondary)' }}>
        <Database size={14} /> Permanent Trade Archive
      </h2>
      <div style={{ maxHeight: '700px', overflowY: 'auto' }}>
        <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 'var(--type-sm)', fontVariantNumeric: 'tabular-nums' }}>
          <thead>
            <tr>
              {['Timestamp', 'Projected Zone', 'Direction', 'Premium', 'Score', 'Context'].map(h => (
                <th key={h} style={{
                  textAlign: 'left', padding: '0.35rem 0.5rem',
                  color: 'var(--text-muted)', fontWeight: 600, fontSize: 'var(--type-sm)',
                  textTransform: 'uppercase', letterSpacing: '0.06em',
                  borderBottom: '1px solid rgba(255,255,255,0.06)'
                }}>{h}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {dbHistory.map(row => {
              const meta = getSignalMeta(row.signal_direction)
              const scoreColor = getScoreColor(row.total_score)
              return (
                <tr key={row.id}>
                  <td style={{ padding: '0.4rem 0.55rem', borderBottom: '1px solid var(--color-border)', color: 'var(--text-muted)', fontFamily: 'var(--font-mono)', fontSize: 'var(--type-micro)', whiteSpace: 'nowrap' }}>
                    {new Date(row.timestamp).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })}
                  </td>
                  <td style={{ padding: '0.4rem 0.55rem', borderBottom: '1px solid var(--color-border)', fontFamily: 'var(--font-mono)', fontWeight: 600, fontSize: 'var(--type-label)' }}>
                    {row.target_strike}
                  </td>
                  <td style={{ padding: '0.4rem 0.55rem', borderBottom: '1px solid var(--color-border)', fontSize: 'var(--type-sm)', fontWeight: 600, color: meta?.color || '#94A3B8' }}>
                    {meta?.label || row.signal_direction}
                  </td>
                  <td style={{ padding: '0.4rem 0.55rem', borderBottom: '1px solid var(--color-border)', fontFamily: 'var(--font-mono)', fontSize: 'var(--type-label)', whiteSpace: 'nowrap' }}>
                    ₹{typeof row.premium_price === 'number' ? row.premium_price.toFixed(1) : row.premium_price}
                  </td>
                  <td style={{ padding: '0.4rem 0.55rem', borderBottom: '1px solid var(--color-border)' }}>
                    <span style={{
                      display: 'inline-block', padding: '1px 5px', borderRadius: '3px',
                      fontSize: 'var(--type-sm)', fontWeight: 600, fontFamily: 'var(--font-mono)',
                      color: scoreColor,
                      background: `${scoreColor}15`,
                      border: `1px solid ${scoreColor}30`
                    }}>
                      {row.total_score > 0 ? Number(row.total_score).toFixed(0) : '--'}
                    </span>
                  </td>
                  <td style={{ padding: '0.4rem 0.55rem', borderBottom: '1px solid var(--color-border)', color: 'var(--text-muted)', fontFamily: 'var(--font-mono)', fontSize: 'var(--type-micro)', whiteSpace: 'nowrap' }}>
                    {row.adx_value != null ? `ADX ${Number(row.adx_value).toFixed(1)}` : ''}{row.adx_value != null && row.pcr_value != null ? ' | ' : ''}{row.pcr_value != null ? `PCR ${Number(row.pcr_value).toFixed(2)}` : ''}
                  </td>
                </tr>
              )
            })}
            {dbHistory.length === 0 && !archiveLoading && (
              <tr><td colSpan="6" style={{ textAlign: 'center', padding: '1.5rem', fontSize: 'var(--type-sm)', color: 'var(--text-muted)', fontFamily: 'var(--font-mono)' }}>No archive entries</td></tr>
            )}
            {dbHistory.length === 0 && archiveLoading && [1,2,3,4].map(i => (
              <tr key={`skel-${i}`}><td colSpan="6" style={{ padding: '0.4rem 0' }}>
                <div className="skeleton skeleton-text" style={{ width: '70%', margin: '0 auto', height: '0.6rem' }} />
              </td></tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  )
}
