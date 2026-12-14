import React, { useEffect, useState, useMemo } from 'react'
import useMarketStore from '../../stores/marketStore'
import { getAuthHeaders } from '../../services/authApi'
import { pollWhileVisible } from '../../utils/pollWhileVisible'

function MetricCard({ label, value, color }) {
  return (
    <div style={{ textAlign: 'center' }}>
      <div style={{ fontSize: 'var(--type-micro)', color: 'var(--text-muted)', letterSpacing: '0.04em', textTransform: 'uppercase', marginBottom: '2px' }}>{label}</div>
      <div style={{ fontFamily: 'var(--font-mono)', fontSize: 'var(--type-sm)', fontWeight: 600, color: color || '#E2E8F0' }}>{value ?? '--'}</div>
    </div>
  )
}

function CtxBadge({ label, value, color }) {
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: '0.3rem' }}>
      <span style={{ color: 'var(--text-muted)', fontSize: 'var(--type-label)', letterSpacing: '0.04em', textTransform: 'uppercase' }}>{label}:</span>
      <span style={{ fontFamily: 'var(--font-mono)', fontSize: 'var(--type-micro)', fontWeight: 600, color: color || '#94A3B8' }}>{value ?? '--'}</span>
    </div>
  )
}

function FlowBadge({ label, value, color }) {
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: '0.3rem' }}>
      <span style={{ color: 'var(--text-muted)', fontSize: 'var(--type-label)', letterSpacing: '0.04em', textTransform: 'uppercase' }}>{label}:</span>
      <span style={{ fontFamily: 'var(--font-mono)', fontSize: 'var(--type-label)', fontWeight: 600, color: color || '#94A3B8' }}>{value ?? '--'}</span>
    </div>
  )
}

function PillarRow({ name, vote, strength, reason, aggression }) {
  const color = vote === 'BULLISH' ? 'var(--signal-bullish)' : vote === 'BEARISH' ? 'var(--signal-bearish)' : 'var(--text-muted)'
  return (
    <div style={{ marginBottom: '0.2rem' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '2px' }}>
        <span style={{ fontSize: 'var(--type-label)', color: 'var(--text-muted)', letterSpacing: '0.04em', textTransform: 'uppercase' }}>{name}</span>
        <span style={{ fontFamily: 'var(--font-mono)', fontSize: 'var(--type-label)', fontWeight: 600, color }}>
          {vote === 'NEUTRAL' ? '\u25CB' : vote === 'BULLISH' ? '\u25B2' : '\u25BC'} {vote} {strength > 0 ? ' ' + strength.toFixed(2) : ''}
        </span>
      </div>
      {typeof aggression === "number" && aggression > 0 && (
        <span style={{ fontSize: 'var(--type-micro)', color: 'var(--text-muted)' }}>agg: {aggression.toFixed(2)}</span>
      )}
      <div style={{ height: '3px', background: 'rgba(255,255,255,0.06)', borderRadius: '2px', overflow: 'hidden' }}>
        <div style={{ width: Math.min(100, (strength || 0) * 100) + '%', height: '100%', background: color, borderRadius: '2px', transition: 'width 0.3s' }} />
      </div>
    </div>
  )
}

export default function EIFEPanel() {
  const eife = useMarketStore(s => s.eife_data)
  const flowHistory = useMarketStore(s => s.flow_history)
  const flowHistoryLoading = useMarketStore(s => s.flowHistoryLoading)
  const updateMarket = useMarketStore(s => s.update)
  const nifty = useMarketStore(s => s.nifty)

  useEffect(() => {
    const fetchFlowHistory = () => {
      updateMarket({ flowHistoryLoading: true })
      fetch('/api/eife', { headers: getAuthHeaders() })
        .then(r => r.json())
        .then(d => { if (d?.flow_history) updateMarket({ flow_history: d.flow_history, flowHistoryLoading: false }) })
        .catch(() => updateMarket({ flowHistoryLoading: false }))
    }
    fetchFlowHistory()
    const stopPolling = pollWhileVisible(fetchFlowHistory, 60000)
    return stopPolling
  }, [])

  // Trade Structure from status data
  const statusData = useMarketStore(s => s.status_data) || {}
  const tradeStruct = statusData?.latest_signal?.trade_structure || statusData?.trade_structure || {}
  const sl = tradeStruct.stop_loss || {}
  const targets = tradeStruct.targets || []
  const mctx = tradeStruct.market_context || {}

  const ifs = eife.ifs ?? 0; const signal = eife.signal ?? 'NEUTRAL'
  const confidence = eife.confidence ?? 0; const agreement = eife.agreement ?? 0
  const evidence = eife.evidence ?? 0; const netStrength = eife.net_strength ?? 0
  const activePillars = eife.active_pillars ?? 0
  const ctx = eife.context ?? {}; const exp = eife.explainability ?? {}
  const rs = eife.rolling_stats ?? {}; const gexProfile = eife.gex_profile ?? []
  const pv = eife.pillar_votes ?? {}; const am = eife.active_modifiers ?? {}
  const microAtm = eife.micro_atm ?? []
  const unifiedProfile = useMemo(() => {
    if (!gexProfile.length && !microAtm.length) return { rows: [], spotIndex: -1, summary: '' }
    const microByStrike = {}
    microAtm.forEach(c => {
      if (!microByStrike[c.strike]) microByStrike[c.strike] = {}
      microByStrike[c.strike][c.type === 'CE' || c.type === 'CALL' ? 'call' : 'put'] = c
    })
    const gexByStrike = {}
    gexProfile.forEach(g => { gexByStrike[g.strike] = g })
    const allStrikes = [...new Set([...gexProfile.map(g => g.strike), ...Object.keys(microByStrike).map(Number)])]
    const sortedStrikes = allStrikes.sort((a, b) => b - a)
    const maxPutOI = Math.max(...Object.values(microByStrike).map(m => m.put?.oi || 0), 1)
    const maxCallOI = Math.max(...Object.values(microByStrike).map(m => m.call?.oi || 0), 1)
    const maxPutGex = Math.max(...gexProfile.map(g => g.put_gex || 0), 1)
    const maxCallGex = Math.max(...gexProfile.map(g => g.call_gex || 0), 1)
    const avgVolume = microAtm.reduce((s, c) => s + (c.volume || 0), 0) / Math.max(microAtm.length, 1)
    let maxPutOIVal = 0, maxCallOIVal = 0, putWallStrike = null, callWallStrike = null
    const rows = sortedStrikes.map(strike => {
      const m = microByStrike[strike] || {}; const put = m.put || {}; const call = m.call || {}
      const g = gexByStrike[strike] || {}
      const putOI = put.oi || 0; const callOI = call.oi || 0
      const putGex = g.put_gex || 0; const callGex = g.call_gex || 0
      if (putOI > maxPutOIVal) { maxPutOIVal = putOI; putWallStrike = strike }
      if (callOI > maxCallOIVal) { maxCallOIVal = callOI; callWallStrike = strike }
      const putOIPct = (putOI / maxPutOI) * 100; const callOIPct = (callOI / maxCallOI) * 100
      const putGexPct = (putGex / maxPutGex) * 100; const callGexPct = (callGex / maxCallGex) * 100
      const isCallWall = strike === callWallStrike; const isPutWall = strike === putWallStrike
      const isResistance = callOI > maxCallOI * 0.5 && callGex > maxCallGex * 0.5
      const isSupport = putOI > maxPutOI * 0.5 && putGex > maxPutGex * 0.5
      const isWeakResistance = callOI > maxCallOI * 0.5 && callGex < maxCallGex * 0.3
      const isWeakSupport = putOI > maxPutOI * 0.5 && putGex < maxPutGex * 0.3
      const isGammaZone = (callGex > maxCallGex * 0.5 && callOI < maxCallOI * 0.3) || (putGex > maxPutGex * 0.5 && putOI < maxPutOI * 0.3)
      const isNeutral = putOI < maxPutOI * 0.3 && callOI < maxCallOI * 0.3 && putGex < maxPutGex * 0.3 && callGex < maxCallGex * 0.3
      const isHighLiq = put.liquidity === 'HIGH' || call.liquidity === 'HIGH'
      const isLowLiq = put.liquidity === 'LOW' || call.liquidity === 'LOW'
      const isVolSpike = (put.volume || 0) > avgVolume * 2 || (call.volume || 0) > avgVolume * 2
      let annotations = []
      // 2026-07-15: was raw colored-circle emoji (\uD83D\uDD34\uD83D\uDFE2\uD83D\uDFE0\uD83D\uDD38) --
      // the only place on the platform using emoji as UI iconography instead
      // of the flat/CSS convention every other panel uses (AnalyticsTopBar,
      // ChainAnalyticsSection, SignalBadge's own colored-dot pattern). Each
      // emoji's fixed color already tracked this row's own computed
      // labelColor below almost exactly (red/orange/teal), so a plain
      // '\u25CF' dot inheriting labelColor is a faithful like-for-like swap,
      // not a loss of information.
      if (isPutWall && isCallWall) annotations.push('\u25CF PIVOT \u25CF BATTLEGROUND')
      else {
        if (isPutWall && isSupport) annotations.push('\u25CF SUPPORT')
        else if (isPutWall) annotations.push('\u25CF PUT WALL')
        if (isCallWall && isResistance) annotations.push('\u25CF RESISTANCE')
        else if (isCallWall) annotations.push('\u25CF CALL WALL')
      }
      if (isWeakResistance) annotations.push('\u25CB WEAK RESISTANCE')
      if (isWeakSupport) annotations.push('\u25CB WEAK SUPPORT')
      if (isGammaZone) annotations.push('\u25CB GAMMA ZONE')
      if (isNeutral) annotations.push('\u25FD NEUTRAL')
      if (isHighLiq && !isLowLiq && (isPutWall || isCallWall || isSupport || isResistance)) annotations.push('\u2713')
      if (isLowLiq) annotations.push('\u26A0')
      let labelColor = '#94A3B8'; let labelWeight = 400
      if (isPutWall && isCallWall) { labelColor = '#E53E3E'; labelWeight = 700 }
      else if (isResistance || isCallWall) { labelColor = 'var(--signal-bearish)'; labelWeight = 600 }
      else if (isSupport || isPutWall) { labelColor = 'var(--signal-bullish)'; labelWeight = 600 }
      if (isGammaZone) { labelColor = 'var(--color-accent-blue)'; labelWeight = 500 }
      if (isLowLiq && !isPutWall && !isCallWall && !isResistance && !isSupport) { labelColor = 'var(--text-muted)'; labelWeight = 400 }
      return { strike, putOI, callOI, putGex, callGex, putOIPct, callOIPct, putGexPct, callGexPct, put, call, annotation: annotations.join(' '), labelColor, labelWeight, isPutWall, isCallWall }
    })
    let spotIndex = -1
    for (let i = 0; i < sortedStrikes.length - 1; i++) {
      if (nifty >= sortedStrikes[i + 1] && nifty <= sortedStrikes[i]) { spotIndex = i + 1; break }
    }
    let summary = ''
    if (putWallStrike && callWallStrike) {
      if (putWallStrike < callWallStrike) summary = 'PUT dominance below ' + callWallStrike + ' | CALL dominance above ' + callWallStrike
      else summary = 'CALL dominance above ' + putWallStrike + ' | PUT dominance below ' + putWallStrike
    }
    const volSpikes = rows.filter(r => (r.put.volume || 0) > avgVolume * 2 || (r.call.volume || 0) > avgVolume * 2)
    if (volSpikes.length) summary += (summary ? ' | ' : '') + 'Vol spike ' + volSpikes.map(r => r.strike).join(', ')
    return { rows, spotIndex, summary }
  }, [gexProfile, microAtm, nifty])

  const sigColor = signal === 'BULLISH' ? 'var(--signal-bullish)' : signal === 'BEARISH' ? 'var(--signal-bearish)' : 'var(--text-muted)'
  if (!eife || Object.keys(eife).length === 0) {
    return (
      <div className="institutional-surface" style={{ padding: '0.75rem' }}>
        <div style={{ fontSize: 'var(--type-label)', color: 'var(--text-muted)', letterSpacing: '0.06em', textTransform: 'uppercase' }}>Institutional Flow Score</div>
        <div style={{ fontFamily: 'var(--font-mono)', fontSize: 'var(--type-body)', color: 'var(--text-muted)', marginTop: '0.3rem' }}>Waiting for EIFE data...</div>
      </div>
    )
  }

  return (
    <div className="institutional-surface" style={{ padding: '0.5rem', marginTop: '0.6rem' }}>
      {/* 1. IFS BANNER */}
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '0.4rem 0.6rem', borderRadius: '6px', marginBottom: '0.4rem', background: sigColor + '15', border: '1px solid ' + sigColor + '30' }}>
        <div style={{ display: 'flex', alignItems: 'baseline', gap: '0.5rem' }}>
          <span style={{ fontFamily: 'var(--font-mono)', fontSize: '1.3rem', fontWeight: 700, color: sigColor }}>{ifs >= 0 ? '+' : ''}{ifs?.toFixed(1)}</span>
          <span style={{ padding: '2px 7px', borderRadius: '4px', fontSize: 'var(--type-micro)', fontWeight: 600, letterSpacing: '0.06em', background: sigColor + '20', color: sigColor }}>{signal}</span>
          <span style={{ fontSize: 'var(--type-label)', color: 'var(--text-muted)', letterSpacing: '0.04em', textTransform: 'uppercase' }}>Institutional Flow Score</span>
        </div>
        <div style={{ display: 'flex', gap: '0.8rem' }}>
          <MetricCard label="Confidence" value={confidence?.toFixed(0) + '%'} color="#E2E8F0" />
          <MetricCard label="Agreement" value={agreement?.toFixed(2)} color="var(--color-accent-blue)" />
          <MetricCard label="Evidence" value={evidence?.toFixed(2)} color="var(--color-accent-blue)" />
          <MetricCard label="Active" value={activePillars?.toString()} color="var(--color-warning)" />
        </div>
      </div>

      {/* 2. UNIFIED OPTIONS PROFILE */}
      <div className="institutional-surface" style={{ padding: '0.4rem', marginBottom: '0.4rem' }}>
        <div style={{ fontSize: 'var(--type-micro)', color: 'var(--text-muted)', letterSpacing: '0.06em', textTransform: 'uppercase', marginBottom: '0.2rem' }}>
          Options Profile <span style={{ color: 'var(--text-muted)', fontWeight: 500 }}>OI + GEX · ±2% ATM</span>
        </div>

        {/* Column header */}
        <div style={{ display: 'flex', alignItems: 'center', gap: '6px', marginBottom: '6px', height: '22px', fontSize: 'var(--type-label)', color: 'var(--text-muted)' }}>
          <div style={{ flex: 0.6, display: 'flex', flexDirection: 'column', alignItems: 'flex-end', paddingRight: '4px', lineHeight: '1.3' }}>
            <span>OI</span>
            <span>GEX</span>
          </div>
          <div style={{ width: '52px', textAlign: 'center' }}>Strike</div>
          <div style={{ flex: 0.6, display: 'flex', flexDirection: 'column', alignItems: 'flex-start', paddingLeft: '4px', lineHeight: '1.3' }}>
            <span>OI</span>
            <span>GEX</span>
          </div>
          <div style={{ width: '130px', paddingLeft: '8px' }}>Interpretation</div>
        </div>

        {unifiedProfile.rows.length > 0 ? (() => {
          const rows = []
          unifiedProfile.rows.forEach((r, i) => {
            // Insert spot line if nifty sits between this strike and next
            if (unifiedProfile.spotIndex >= 0 && i === unifiedProfile.spotIndex) {
              rows.push(
                <div key={'spot-' + r.strike} style={{ display: 'flex', alignItems: 'center', gap: '6px', height: '24px', marginBottom: '3px', marginTop: '3px' }}>
                  <div style={{ flex: 0.6, height: '1px', background: 'rgba(255,255,255,0.15)' }} />
                  <span style={{ fontFamily: 'var(--font-mono)', fontSize: 'var(--type-label)', fontWeight: 600, color: '#E2E8F0', width: '56px', textAlign: 'center' }}>
                    NIFTY {nifty.toFixed(0)}
                  </span>
                  <div style={{ flex: 0.6, height: '1px', background: 'rgba(255,255,255,0.15)' }} />
                  <div style={{ width: '130px', paddingLeft: '8px' }} />
                </div>
              )
            }

            rows.push(
              <div key={r.strike} style={{ display: 'flex', alignItems: 'center', gap: '6px', marginBottom: '3px', height: '22px', fontSize: 'var(--type-micro)' }}>
                {/* PUT side: two stacked bars right-aligned */}
                <div style={{ flex: 0.6, display: 'flex', flexDirection: 'column', alignItems: 'flex-end', justifyContent: 'center', height: '100%' }}>
                  <div style={{ width: r.putOIPct > 0 ? r.putOIPct + '%' : '0%', height: '7px', background: 'color-mix(in srgb, var(--instrument-put) 85%, transparent)', borderRadius: '2px 0 0 0', minWidth: r.putOI > 0 ? '2px' : '0', marginBottom: '1px' }}
                    title={'PUT OI: ' + (r.putOI / 100000).toFixed(1) + 'L | Vol: ' + (r.put.volume || 0).toLocaleString() + ' | Spread: ' + ((r.put.spread || 0) * 100).toFixed(1) + '% | Liq: ' + (r.put.liquidity || '-')} />
                  <div style={{ width: r.putGexPct > 0 ? r.putGexPct + '%' : '0%', height: '5px', background: 'repeating-linear-gradient(45deg, transparent, transparent 1px, color-mix(in srgb, var(--instrument-put) 50%, transparent) 1px, color-mix(in srgb, var(--instrument-put) 50%, transparent) 3px)', borderRadius: '0 0 0 2px', minWidth: r.putGex > 0 ? '2px' : '0' }}
                    title={'PUT GEX: ' + (r.putGex || 0).toFixed(1)} />
                </div>

                {/* Strike label */}
                <span style={{ width: '56px', textAlign: 'center', fontFamily: 'var(--font-mono)', color: '#94A3B8', fontWeight: 600, fontSize: 'var(--type-label)' }}>{r.strike}</span>

                {/* CALL side: two stacked bars left-aligned */}
                <div style={{ flex: 0.6, display: 'flex', flexDirection: 'column', alignItems: 'flex-start', justifyContent: 'center', height: '100%' }}>
                  <div style={{ width: r.callOIPct > 0 ? r.callOIPct + '%' : '0%', height: '7px', background: 'color-mix(in srgb, var(--instrument-call) 85%, transparent)', borderRadius: '0 2px 0 0', minWidth: r.callOI > 0 ? '2px' : '0', marginBottom: '1px' }}
                    title={'CALL OI: ' + (r.callOI / 100000).toFixed(1) + 'L | Vol: ' + (r.call.volume || 0).toLocaleString() + ' | Spread: ' + ((r.call.spread || 0) * 100).toFixed(1) + '% | Liq: ' + (r.call.liquidity || '-')} />
                  <div style={{ width: r.callGexPct > 0 ? r.callGexPct + '%' : '0%', height: '5px', background: 'repeating-linear-gradient(45deg, transparent, transparent 1px, color-mix(in srgb, var(--instrument-call) 50%, transparent) 1px, color-mix(in srgb, var(--instrument-call) 50%, transparent) 3px)', borderRadius: '0 0 2px 0', minWidth: r.callGex > 0 ? '2px' : '0' }}
                    title={'CALL GEX: ' + (r.callGex || 0).toFixed(1)} />
                </div>

                {/* Annotation */}
                <div style={{ width: '130px', paddingLeft: '8px', textAlign: 'left', fontSize: 'var(--type-micro)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                  {r.annotation ? (
                    <span style={{ color: r.labelColor, fontWeight: r.labelWeight }}>{r.annotation}</span>
                  ) : null}
                </div>
              </div>
            )
          })
          return rows
        })() : (
          <div style={{ fontFamily: 'var(--font-mono)', fontSize: 'var(--type-label)', color: 'var(--text-muted)', padding: '0.3rem 0' }}>No options data</div>
        )}

        {/* Summary line */}
        {unifiedProfile.summary ? (
          <div style={{ fontSize: 'var(--type-micro)', color: 'var(--text-muted)', fontFamily: 'var(--font-mono)', padding: '0.2rem 0', borderTop: '1px solid rgba(255,255,255,0.04)', marginTop: '0.15rem' }}>
            {unifiedProfile.summary}
          </div>
        ) : null}
      </div>

      {/* 3. FLOW HISTORY */}
      <div className="institutional-surface" style={{ padding: '0.4rem', marginBottom: '0.4rem' }}>
        <div style={{ fontSize: 'var(--type-micro)', color: 'var(--text-muted)', letterSpacing: '0.06em', textTransform: 'uppercase', marginBottom: '0.2rem' }}>
          Flow History <span style={{ color: 'var(--color-accent-blue)' }}>─</span> PCR z <span style={{ color: 'var(--color-warning)', marginLeft: '0.4rem' }}>─</span> ΔOI z
        </div>
        {flowHistoryLoading && flowHistory.length === 0 ? (
          <div style={{ fontFamily: 'var(--font-mono)', fontSize: 'var(--type-label)', color: 'var(--text-muted)', height: '120px', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>Loading flow history...</div>
        ) : flowHistory.length < 2 ? (
          <div style={{ fontFamily: 'var(--font-mono)', fontSize: 'var(--type-label)', color: 'var(--text-muted)', height: '120px', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>No flow history</div>
        ) : (
          <svg width="100%" height="120" viewBox="0 0 1000 120" preserveAspectRatio="none" style={{ display: 'block' }}>
            {(() => {
              const displayData = flowHistory.length > 100 ? flowHistory.slice(-100) : flowHistory
              const n = displayData.length
              const xs = displayData.map((_, i) => (i / (n - 1)) * 1000)
              const yMap = (v) => Math.max(0, Math.min(120, 60 - (v || 0) * 10))
              const pcrPts = xs.map((x, i) => `${x},${yMap(displayData[i].pcr)}`).join(' ')
              const oiPts = xs.map((x, i) => `${x},${yMap(displayData[i].netOi)}`).join(' ')
              const last = displayData[n - 1]
              const hasSpot = displayData.some(h => h.spot > 0)
              let pricePts = ''
              if (hasSpot) {
                const prices = displayData.filter(h => h.spot > 0).map(h => h.spot)
                const minP = Math.min(...prices); const maxP = Math.max(...prices)
                const range = maxP - minP || 1
                pricePts = xs.map((x, i) => {
                  const s = displayData[i].spot || 0
                  return `${x},${Math.max(0, Math.min(120, 60 - (((s - minP) / range) - 0.5) * 100))}`
                }).join(' ')
              }
              return (
                <>
                  <rect x="0" y="50" width="1000" height="20" fill="rgba(255,255,255,0.02)" />
                  <rect x="0" y="40" width="1000" height="40" fill="rgba(255,255,255,0.025)" />
                  <line x1="0" y1="60" x2="1000" y2="60" stroke="rgba(255,255,255,0.12)" strokeWidth="1" strokeDasharray="4,4" />
                  <line x1="0" y1="40" x2="1000" y2="40" stroke="rgba(255,255,255,0.06)" strokeWidth="1" strokeDasharray="2,4" />
                  <line x1="0" y1="80" x2="1000" y2="80" stroke="rgba(255,255,255,0.06)" strokeWidth="1" strokeDasharray="2,4" />
                  <text x="995" y="43" fill="rgba(255,255,255,0.15)" fontSize="10" fontFamily="var(--font-mono)" textAnchor="end">+2σ</text>
                  <text x="995" y="83" fill="rgba(255,255,255,0.15)" fontSize="10" fontFamily="var(--font-mono)" textAnchor="end">−2σ</text>
                  <defs>
                    <linearGradient id="pcrFill" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="0%" stopColor="var(--color-accent-blue)" stopOpacity="0.2" />
                      <stop offset="100%" stopColor="var(--color-accent-blue)" stopOpacity="0.01" />
                    </linearGradient>
                    <linearGradient id="oiFill" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="0%" stopColor="var(--color-warning)" stopOpacity="0.2" />
                      <stop offset="100%" stopColor="var(--color-warning)" stopOpacity="0.01" />
                    </linearGradient>
                  </defs>
                  <path d={`M${xs[0]},60 L${pcrPts} L${xs[n-1]},60 Z`} fill="url(#pcrFill)" />
                  <path d={`M${xs[0]},60 L${oiPts} L${xs[n-1]},60 Z`} fill="url(#oiFill)" />
                  {displayData.map((h, i) => {
                    if (i < 2) return null
                    const pd = h.pcr - displayData[i-1].pcr
                    const od = h.netOi - displayData[i-1].netOi
                    if (Math.sign(pd) === Math.sign(od) || Math.abs(pd) < 0.05 || Math.abs(od) < 0.05) return null
                    const ym = (yMap(h.pcr) + yMap(h.netOi)) / 2
                    return <circle key={'d'+i} cx={xs[i]} cy={ym} r="3" fill="transparent" stroke="rgba(255,255,255,0.4)" strokeWidth="1" />
                  })}
                  {hasSpot && pricePts && (
                    <polyline fill="none" stroke="rgba(255,255,255,0.2)" strokeWidth="1" points={pricePts} />
                  )}
                  <polyline fill="none" stroke="var(--color-accent-blue)" strokeWidth="1.5" points={pcrPts} />
                  <polyline fill="none" stroke="var(--color-warning)" strokeWidth="1.5" points={oiPts} />
                  {displayData.map((h, i) => (
                    <rect key={'ht-'+i} x={xs[i] - 5} y="0" width="10" height="120" fill="transparent">
                      <title>{new Date((h.time||0)*1000).toLocaleTimeString('en-IN')} | PCR: {h.pcr?.toFixed(2)} | ΔOI: {h.netOi?.toFixed(2)} | IFS: {h.ifs?.toFixed(1)}{h.spot > 0 ? ' | NIFTY: '+h.spot : ''}</title>
                    </rect>
                  ))}
                  <text x="990" y="26" fill="var(--color-accent-blue)" fontSize="11" fontWeight="600" textAnchor="end" fontFamily="var(--font-mono)">
                    PCR {last.pcr >= 0 ? '+' : ''}{last.pcr.toFixed(2)}
                  </text>
                  <text x="990" y="40" fill="var(--color-warning)" fontSize="11" fontWeight="600" textAnchor="end" fontFamily="var(--font-mono)">
                    ΔOI {last.netOi >= 0 ? '+' : ''}{last.netOi.toFixed(2)}
                  </text>
                </>
              )
            })()}
          </svg>
        )}
      </div>
      {/* 4. PILLAR VOTES + MODIFIERS */}
      <div style={{ display: 'flex', gap: '0.4rem', marginBottom: '0.4rem' }}>
        <div className="institutional-surface" style={{ flex: 1, padding: '0.4rem' }}>
          <div style={{ fontSize: 'var(--type-micro)', color: 'var(--text-muted)', letterSpacing: '0.06em', textTransform: 'uppercase', marginBottom: '0.2rem' }}>Pillar Votes</div>
          {pv?.price_plus_oi && <PillarRow name="Price+OI" vote={pv.price_plus_oi.vote} strength={pv.price_plus_oi.strength} reason={pv.price_plus_oi.reason} aggression={pv.price_plus_oi.aggression} />}
          {pv?.pcr_trend && <PillarRow name="PCR Trend" vote={pv.pcr_trend.vote} strength={pv.pcr_trend.strength} reason={pv.pcr_trend.reason} />}
          {pv?.wall_structure && <PillarRow name="Wall Structure" vote={pv.wall_structure.vote} strength={pv.wall_structure.strength} reason={pv.wall_structure.reason} />}
        </div>
        <div className="institutional-surface" style={{ flex: 1, padding: '0.4rem' }}>
          <div style={{ fontSize: 'var(--type-micro)', color: 'var(--text-muted)', letterSpacing: '0.06em', textTransform: 'uppercase', marginBottom: '0.2rem' }}>Expiry Modifiers</div>
          {am?.max_pain ? (
            <div style={{ marginBottom: '0.2rem' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 'var(--type-label)' }}>
                <span style={{ color: 'var(--text-muted)', textTransform: 'uppercase' }}>Max Pain</span>
                <span style={{ fontFamily: 'var(--font-mono)', fontWeight: 600, color: am.max_pain.vote === 'BULLISH' ? 'var(--signal-bullish)' : 'var(--signal-bearish)' }}>{am.max_pain.vote} {am.max_pain.strength?.toFixed(2)}</span>
              </div>
              <div style={{ height: '3px', background: 'rgba(255,255,255,0.06)', borderRadius: '2px', overflow: 'hidden', marginTop: '2px' }}>
                <div style={{ width: (am.max_pain.strength || 0) * 100 + '%', height: '100%', background: am.max_pain.vote === 'BULLISH' ? 'var(--signal-bullish)' : 'var(--signal-bearish)', borderRadius: '2px' }} />
              </div>
              <div style={{ fontSize: 'var(--type-micro)', color: 'var(--text-muted)', marginTop: '2px' }}>{am.max_pain.reason}</div>
            </div>
          ) : <div style={{ fontSize: 'var(--type-label)', color: 'var(--text-muted)' }}>Max Pain \u2014 inactive</div>}
          {am?.pin_strike ? (
            <div>
              <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 'var(--type-label)' }}>
                <span style={{ color: 'var(--text-muted)', textTransform: 'uppercase' }}>Pin Strike</span>
                <span style={{ fontFamily: 'var(--font-mono)', fontWeight: 600, color: am.pin_strike.vote === 'BULLISH' ? 'var(--signal-bullish)' : 'var(--signal-bearish)' }}>{am.pin_strike.vote} {am.pin_strike.strength?.toFixed(2)}</span>
              </div>
              <div style={{ fontSize: 'var(--type-micro)', color: 'var(--text-muted)' }}>{am.pin_strike.reason}</div>
            </div>
          ) : <div style={{ fontSize: 'var(--type-label)', color: 'var(--text-muted)' }}>Pin Strike \u2014 inactive</div>}
        </div>
      </div>

      {/* 5. CONTEXT STRIP */}
      <div style={{ display: 'flex', gap: '0.6rem', padding: '0.3rem 0.4rem', borderTop: '1px solid rgba(255,255,255,0.04)', borderBottom: '1px solid rgba(255,255,255,0.04)', marginBottom: '0.3rem', flexWrap: 'wrap' }}>
        <CtxBadge label="Gamma" value={ctx?.gamma_regime} color={ctx?.gamma_regime === 'LONG_GAMMA' ? 'var(--color-accent-blue)' : ctx?.gamma_regime === 'SHORT_GAMMA' ? 'var(--color-warning)' : 'var(--text-muted)'} />
        <CtxBadge label="Regime" value={ctx?.market_regime} color="var(--color-accent-blue)" />
        <CtxBadge label="Max Pain" value={ctx?.max_pain_strike || '--'} />
        <CtxBadge label="Deviation" value={ctx?.max_pain_deviation != null ? (ctx.max_pain_deviation >= 0 ? '+' : '') + Number(ctx.max_pain_deviation).toFixed(0) : '--'} color={ctx?.max_pain_deviation > 0 ? 'var(--color-warning)' : 'var(--color-accent-blue)'} />
        <CtxBadge label="DTE" value={ctx?.days_to_expiry ? ctx.days_to_expiry + 'd' : '--'} />
        <CtxBadge label="Net GEX" value={ctx?.net_gex ? (ctx.net_gex / 1e7).toFixed(1) + 'Cr' : '--'} />
      </div>

      {/* 6. FLOW STATS STRIP */}
      <div style={{ display: 'flex', gap: '0.6rem', padding: '0.2rem 0.4rem', marginBottom: '0.3rem', flexWrap: 'wrap' }}>
        <FlowBadge label="PCR z" value={rs?.pcr_zscore?.toFixed(2)} color={Math.abs(rs?.pcr_zscore || 0) > 2 ? 'var(--color-accent-blue)' : '#94A3B8'} />
        <FlowBadge label="HHI z" value={rs?.hhi_zscore?.toFixed(2)} />
        <FlowBadge label="\u0394OI z" value={rs?.net_delta_oi_zscore?.toFixed(2)} color={Math.abs(rs?.net_delta_oi_zscore || 0) > 2 ? 'var(--color-accent-blue)' : '#94A3B8'} />
        <FlowBadge label="RVOL" value={rs?.rvol?.toFixed(2)} color={(rs?.rvol || 0) > 1.2 ? 'var(--color-accent-blue)' : '#94A3B8'} />
        <FlowBadge label="Aggression" value={pv?.price_plus_oi?.aggression?.toFixed(2)} color={(pv?.price_plus_oi?.aggression || 0) > 0.7 ? 'var(--color-accent-blue)' : '#94A3B8'} />
      </div>

      {/* 7. TRADE STRUCTURE */}
      {sl.premium_level > 0 ? (
        <div style={{ padding: '0.3rem 0.4rem', borderTop: '1px solid rgba(255,255,255,0.04)' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 'var(--type-label)', color: 'var(--text-muted)', letterSpacing: '0.06em', textTransform: 'uppercase', marginBottom: '0.3rem' }}>
            <span>Trade Structure</span>
            <span style={{ color: '#94A3B8' }}>{mctx.regime} (ADX {mctx.adx})</span>
          </div>
          <div style={{ marginBottom: '0.25rem' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 'var(--type-label)' }}>
              <span style={{ color: '#94A3B8' }}>
                Stop Loss {sl.source ? <span style={{ color: 'var(--color-accent-blue)', fontSize: 'var(--type-micro)' }}>· {sl.source}</span> : ''}
              </span>
              <span style={{ fontFamily: 'var(--font-mono)', fontSize: 'var(--type-sm)', fontWeight: 600, color: '#E2E8F0' }}>
                {'\u20b9'}{sl.premium_level?.toFixed(1)} <span style={{ fontSize: 'var(--type-label)', color: 'var(--signal-bearish)' }}>({sl.loss_pct?.toFixed(1)}%)</span>
              </span>
            </div>
            {sl.index_level > 0 && (
              <div style={{ fontSize: 'var(--type-micro)', color: 'var(--text-muted)', fontFamily: 'var(--font-mono)' }}>
                NIFTY {sl.index_level?.toFixed(0)}
              </div>
            )}
            {sl.warning && (
              <div style={{ fontSize: 'var(--type-micro)', color: 'var(--color-warning)', marginTop: '0.1rem' }}>
                {'\u26a0'} {sl.warning}
              </div>
            )}
            {sl.reasoning?.length > 0 && (
              <div style={{ display: 'flex', gap: '0.3rem', flexWrap: 'wrap', marginTop: '0.15rem' }}>
                {sl.reasoning.slice(0,3).map((r, i) => (
                  <span key={i} style={{ fontSize: 'var(--type-micro)', color: '#94A3B8', background: 'rgba(255,255,255,0.04)', padding: '0.05rem 0.3rem', borderRadius: '3px' }}>
                    {r.source} {r.level ? '\u00b7 ' + r.level?.toFixed(0) : ''} \u00b7 {r.score}
                  </span>
                ))}
              </div>
            )}
          </div>
          {targets.length > 0 && (
            <div>
              <div style={{ display: 'flex', gap: '0.8rem' }}>
                {targets.map((t, i) => {
                  const colors = ['var(--color-accent)', 'var(--color-warning)', 'var(--color-accent-blue)']
                  return (
                    <div key={t.tier} style={{ flex: 1, borderRadius: '4px', padding: '0.15rem 0.3rem' }}>
                      <div style={{ fontSize: 'var(--type-micro)', color: colors[i], fontWeight: 600 }}>{t.tier}</div>
                      <div style={{ fontFamily: 'var(--font-mono)', fontSize: 'var(--type-sm)', fontWeight: 600, color: '#E2E8F0' }}>
                        {'\u20b9'}{t.premium_level?.toFixed(1)}
                      </div>
                      <div style={{ fontSize: 'var(--type-micro)', color: 'var(--signal-bullish)' }}>+{t.gain_pct?.toFixed(1)}%</div>
                      <div style={{ fontSize: 'var(--type-micro)', color: '#94A3B8' }}>
                        RR {t.rr_ratio?.toFixed(2)} \u00b7 {t.source}
                      </div>
                    </div>
                  )
                })}
              </div>
            </div>
          )}
        </div>
      ) : null}

      {/* 8. EXPLAINABILITY */}
      <details>
        <summary style={{ fontSize: 'var(--type-micro)', color: 'var(--text-muted)', cursor: 'pointer', letterSpacing: '0.04em', textTransform: 'uppercase', padding: '0.2rem 0.4rem' }}>Explainability</summary>
        <div style={{ padding: '0.2rem 0.4rem', fontSize: 'var(--type-micro)', color: '#94A3B8', lineHeight: '1.4' }}>
          {exp?.summary || 'No explanation'}
          {exp?.confidence_breakdown && (
            <div style={{ marginTop: '0.2rem', display: 'flex', gap: '0.8rem', fontSize: 'var(--type-label)' }}>
              <span>Agreement: <strong style={{ color: '#E2E8F0' }}>{exp.confidence_breakdown.agreement?.toFixed(2)}</strong></span>
              <span>Evidence: <strong style={{ color: '#E2E8F0' }}>{exp.confidence_breakdown.evidence?.toFixed(2)}</strong></span>
              <span>Base: <strong style={{ color: '#E2E8F0' }}>{exp.confidence_breakdown.base_confidence?.toFixed(0)}%</strong></span>
              <span>RVOL: <strong style={{ color: (exp.confidence_breakdown.rvol_impact || 0) > 0 ? 'var(--signal-bullish)' : 'var(--signal-bearish)' }}>{(exp.confidence_breakdown.rvol_impact || 0) >= 0 ? '+' : ''}{(exp.confidence_breakdown.rvol_impact || 0) * 100}%</strong></span>
              <span>HHI: <strong style={{ color: (exp.confidence_breakdown.hhi_impact || 0) > 0 ? 'var(--signal-bullish)' : 'var(--signal-bearish)' }}>{(exp.confidence_breakdown.hhi_impact || 0) >= 0 ? '+' : ''}{(exp.confidence_breakdown.hhi_impact || 0) * 100}%</strong></span>
              <span>ΔOI: <strong style={{ color: (exp.confidence_breakdown.net_oi_delta_impact || 0) > 0 ? 'var(--signal-bullish)' : 'var(--signal-bearish)' }}>{(exp.confidence_breakdown.net_oi_delta_impact || 0) >= 0 ? '+' : ''}{(exp.confidence_breakdown.net_oi_delta_impact || 0) * 100}%</strong></span>
            </div>
          )}
        </div>
      </details>
    </div>
  )
}
