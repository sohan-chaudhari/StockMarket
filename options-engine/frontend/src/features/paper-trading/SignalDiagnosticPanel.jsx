import { useState, useEffect, useRef } from 'react'
import { fetchSignalDiagnostic } from '../../services/paperTradingApi'

const GATE_STATUS_STYLE = {
  PASS:    { color: 'var(--signal-bullish)',  icon: '✓' },
  BLOCKED: { color: 'var(--signal-bearish)',  icon: '✕' },
  PENDING: { color: '#D69E2E',               icon: '◐' },
}

const SYMBOL_STATUS_STYLE = {
  READY:    { color: 'var(--signal-bullish)',  bg: 'rgba(74,222,128,0.10)', label: '● READY' },
  PENDING:  { color: '#D69E2E',               bg: 'rgba(214,158,46,0.10)',  label: '◐ NEARLY READY' },
  BLOCKED:  { color: 'var(--signal-bearish)',  bg: 'rgba(232,145,145,0.10)', label: '✕ BLOCKED' },
  AUTO_OFF: { color: '#718096',               bg: 'rgba(113,128,150,0.10)', label: '○ AUTO-EXEC OFF' },
  WAITING:  { color: '#A0AEC0',               bg: 'rgba(160,174,192,0.08)', label: '… MONITORING' },
  NO_DATA:  { color: '#718096',               bg: 'rgba(113,128,150,0.08)', label: '— NO DATA' },
}

function ScoreBar({ score, threshold }) {
  if (score == null) return null
  const pct = Math.min(100, Math.max(0, (score / 100) * 100))
  const thresholdPct = Math.min(100, Math.max(0, threshold))
  const color = score >= threshold ? 'var(--signal-bullish)' : '#D69E2E'
  return (
    <div style={{ marginBottom: '0.5rem' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: '0.25rem' }}>
        <span style={{ fontSize: 'var(--type-label)', color: '#718096', fontFamily: 'var(--font-mono)', letterSpacing: '0.05em' }}>
          SIGNAL SCORE
        </span>
        <span style={{ fontSize: 'var(--type-sm)', fontFamily: 'var(--font-mono)', color, fontWeight: 700 }}>
          {score.toFixed(0)} <span style={{ color: '#4A5568', fontWeight: 400 }}>/ {threshold.toFixed(0)} min</span>
        </span>
      </div>
      <div style={{ height: '5px', background: 'rgba(255,255,255,0.06)', borderRadius: '3px', position: 'relative' }}>
        <div style={{
          height: '100%', borderRadius: '3px',
          width: `${pct}%`, background: color,
          transition: 'width 0.4s ease',
        }} />
        <div style={{
          position: 'absolute', top: '-2px', bottom: '-2px',
          left: `${thresholdPct}%`, width: '2px',
          background: 'rgba(255,255,255,0.35)', borderRadius: '2px',
        }} title={`Your min score: ${threshold}`} />
      </div>
    </div>
  )
}

function AdxBar({ adx }) {
  if (adx == null) return null
  const pct = Math.min(100, Math.max(0, (adx / 60) * 100))
  const goodZone = adx >= 30 && adx <= 44
  const color = goodZone ? 'var(--signal-bullish)' : adx < 30 ? '#D69E2E' : 'var(--signal-bearish)'
  const label = adx < 30 ? 'RANGING' : adx <= 44 ? 'TRENDING' : 'EXHAUSTED'
  return (
    <div style={{ marginBottom: '0.75rem' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: '0.25rem' }}>
        <span style={{ fontSize: 'var(--type-label)', color: '#718096', fontFamily: 'var(--font-mono)', letterSpacing: '0.05em' }}>
          ADX (15M)
        </span>
        <span style={{ fontSize: 'var(--type-sm)', fontFamily: 'var(--font-mono)', color, fontWeight: 700 }}>
          {adx.toFixed(1)} <span style={{ color: '#4A5568' }}>— {label}</span>
        </span>
      </div>
      <div style={{ height: '5px', background: 'rgba(255,255,255,0.06)', borderRadius: '3px', position: 'relative' }}>
        {/* Good zone highlight: 30-44 out of 60 = 50% to 73.3% */}
        <div style={{
          position: 'absolute', top: 0, bottom: 0,
          left: '50%', width: '23.3%',
          background: 'rgba(74,222,128,0.15)', borderRadius: '2px',
        }} />
        <div style={{
          height: '100%', borderRadius: '3px',
          width: `${pct}%`, background: color,
          transition: 'width 0.4s ease',
        }} />
      </div>
      <div style={{ display: 'flex', justifyContent: 'space-between', marginTop: '0.15rem' }}>
        <span style={{ fontSize: 'var(--type-micro)', color: '#4A5568' }}>0</span>
        <span style={{ fontSize: 'var(--type-micro)', color: 'rgba(74,222,128,0.6)' }}>30 ▸ 44 (ideal)</span>
        <span style={{ fontSize: 'var(--type-micro)', color: '#4A5568' }}>60</span>
      </div>
    </div>
  )
}

function GateRow({ gate }) {
  const s = GATE_STATUS_STYLE[gate.status] || GATE_STATUS_STYLE.PENDING
  return (
    <div style={{
      display: 'flex', gap: '0.5rem', alignItems: 'flex-start',
      padding: '0.35rem 0',
      borderBottom: '1px solid rgba(255,255,255,0.04)',
    }}>
      <span style={{ color: s.color, fontFamily: 'var(--font-mono)', fontSize: 'var(--type-sm)', minWidth: '14px', paddingTop: '1px' }}>
        {s.icon}
      </span>
      <div style={{ flex: 1, minWidth: 0 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '0.4rem', flexWrap: 'wrap' }}>
          <span style={{ fontSize: 'var(--type-label)', fontFamily: 'var(--font-mono)', color: '#718096', letterSpacing: '0.04em' }}>
            GATE {gate.gate}
          </span>
          <span style={{ fontSize: 'var(--type-sm)', color: '#C4D0E3', fontWeight: 500 }}>{gate.name}</span>
        </div>
        <p style={{ margin: '0.15rem 0 0', fontSize: 'var(--type-label)', color: '#718096', lineHeight: 1.4 }}>
          {gate.explanation}
        </p>
      </div>
    </div>
  )
}

function SymbolCard({ data }) {
  const [expanded, setExpanded] = useState(false)
  const ss = SYMBOL_STATUS_STYLE[data.status] || SYMBOL_STATUS_STYLE.WAITING

  return (
    <div style={{
      border: '1px solid rgba(255,255,255,0.07)',
      borderRadius: '6px',
      overflow: 'hidden',
      marginBottom: '0.5rem',
      background: ss.bg,
    }}>
      {/* Header row */}
      <div
        onClick={() => setExpanded(e => !e)}
        style={{
          display: 'flex', alignItems: 'center', gap: '0.75rem',
          padding: '0.6rem 0.75rem', cursor: 'pointer',
          userSelect: 'none',
        }}
      >
        <span style={{ fontFamily: 'var(--font-mono)', fontSize: 'var(--type-sm)', color: '#C4D0E3', fontWeight: 700, minWidth: '80px' }}>
          {data.symbol}
        </span>
        <span style={{ fontSize: 'var(--type-label)', fontFamily: 'var(--font-mono)', color: ss.color, fontWeight: 600 }}>
          {ss.label}
        </span>
        {data.signal && data.signal !== 'NO_SIGNAL' && data.signal !== 'NO_TRADE' && (
          <span style={{
            fontSize: 'var(--type-label)', fontFamily: 'var(--font-mono)',
            background: 'rgba(255,255,255,0.06)', color: '#A0AEC0',
            padding: '2px 6px', borderRadius: '3px', marginLeft: 'auto',
          }}>
            {data.signal}
          </span>
        )}
        <span style={{ color: '#4A5568', fontSize: 'var(--type-label)', marginLeft: data.signal && data.signal !== 'NO_SIGNAL' ? '0' : 'auto' }}>
          {expanded ? '▲' : '▼'}
        </span>
      </div>

      {/* Status label */}
      {data.status_label && (
        <div style={{ padding: '0 0.75rem 0.4rem', fontSize: 'var(--type-label)', color: '#718096' }}>
          {data.status_label}
        </div>
      )}

      {/* Expanded detail */}
      {expanded && (
        <div style={{ padding: '0.5rem 0.75rem 0.75rem', borderTop: '1px solid rgba(255,255,255,0.06)' }}>
          {data.score != null && (
            <ScoreBar score={data.score} threshold={data.user_min_score || 85} />
          )}
          {data.adx != null && <AdxBar adx={data.adx} />}

          {data.regime && (
            <div style={{ marginBottom: '0.75rem' }}>
              <span style={{ fontSize: 'var(--type-label)', color: '#718096', fontFamily: 'var(--font-mono)', letterSpacing: '0.05em' }}>
                REGIME
              </span>{' '}
              <span style={{ fontSize: 'var(--type-label)', color: '#A0AEC0' }}>{data.regime.replace(/_/g, ' ')}</span>
              {data.theta_score > 0 && (
                <span style={{ fontSize: 'var(--type-label)', color: '#718096', marginLeft: '1rem' }}>
                  θ score: <span style={{ color: data.theta_score >= 20 ? 'var(--signal-bullish)' : '#D69E2E' }}>
                    {data.theta_score.toFixed(0)}/100
                  </span>
                </span>
              )}
            </div>
          )}

          <div style={{ fontSize: 'var(--type-label)', color: '#718096', fontFamily: 'var(--font-mono)', letterSpacing: '0.05em', marginBottom: '0.35rem' }}>
            GATE WATERFALL
          </div>
          {(data.gates || []).map((gate, i) => (
            <GateRow key={i} gate={gate} />
          ))}
        </div>
      )}
    </div>
  )
}

export function SignalDiagnosticPanel() {
  const [data, setData] = useState(null)
  const [error, setError] = useState(false)
  const intervalRef = useRef(null)

  const poll = async () => {
    try {
      const res = await fetchSignalDiagnostic()
      setData(res)
      setError(false)
    } catch {
      setError(true)
    }
  }

  useEffect(() => {
    poll()
    intervalRef.current = setInterval(poll, 10_000)
    return () => clearInterval(intervalRef.current)
  }, [])

  if (error || !data) {
    // See ExecStatusPanel: this panel explains gate blocks, so it must degrade
    // visibly rather than disappear.
    return (
      <div className="glass-panel panel panel--compact" role="status"
           style={{ fontSize: 'var(--type-label)', color: 'var(--color-warning)' }}>
        ⚠ Signal diagnostics unavailable{error ? ` — ${error}` : ''}.
      </div>
    )
  }

  const { symbols, current_ist, market_open, gate7_clear, gate8_clear, pre_market } = data

  let marketLabel = '● MARKET HOURS'
  let marketColor = 'var(--signal-bullish)'
  if (pre_market) {
    marketLabel = '○ PRE-MARKET'
    marketColor = '#718096'
  } else if (!market_open) {
    marketLabel = '○ MARKET CLOSED'
    marketColor = '#718096'
  } else if (!gate7_clear) {
    marketLabel = '◐ OPENING (GATE 7)'
    marketColor = '#D69E2E'
  } else if (!gate8_clear) {
    marketLabel = '✕ EOD CUTOFF'
    marketColor = 'var(--signal-bearish)'
  }

  return (
    <div className="glass-panel panel panel--banner" style={{ marginBottom: '0.75rem' }}>
      {/* Panel header */}
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '0.75rem' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
          <span style={{ fontSize: 'var(--type-label)', fontFamily: 'var(--font-mono)', letterSpacing: '0.1em', color: '#718096' }}>
            SIGNAL DIAGNOSTICS
          </span>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem' }}>
          <span style={{ fontSize: 'var(--type-label)', fontFamily: 'var(--font-mono)', color: marketColor }}>
            {marketLabel}
          </span>
          <span style={{ fontSize: 'var(--type-label)', color: '#4A5568', fontFamily: 'var(--font-mono)' }}>
            {current_ist} IST
          </span>
        </div>
      </div>

      {/* Per-symbol cards */}
      {(symbols || []).map(sym => (
        <SymbolCard key={sym.symbol} data={sym} />
      ))}

      <p style={{ margin: '0.5rem 0 0', fontSize: 'var(--type-label)', color: '#4A5568', textAlign: 'right' }}>
        Refreshes every 10s · Click a symbol to expand gate detail
      </p>
    </div>
  )
}
