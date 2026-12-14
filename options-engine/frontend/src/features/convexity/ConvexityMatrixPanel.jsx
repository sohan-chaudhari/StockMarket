import React, { useEffect, useState } from 'react'
import useMarketStore from '../../stores/marketStore'
import useSignalStore from '../../stores/signalStore'
import useUIStore from '../../stores/uiStore'

export default function ConvexityMatrixPanel({ latest: _latest, instruments: _instruments, selectedOption: _selectedOption, handleOptionSelect: _handleOptionSelect }) {
    const [clock, setClock] = useState(() => new Date())
    useEffect(() => {
        const id = setInterval(() => setClock(new Date()), 1000)
        return () => clearInterval(id)
    }, [])
    const storeLatest = useSignalStore(s => s.latest)
    const storeInstruments = useMarketStore(s => s.instruments)
    const storeSelectedOption = useUIStore(s => s.selectedOption)
    const storeSetSelectedOption = useUIStore(s => s.setSelectedOption)
    const latest = _latest?.strike_opportunities ? _latest : storeLatest
    const instruments = _instruments?.symbol ? _instruments : (storeInstruments || {})
    const selectedOption = _selectedOption?.strike ? _selectedOption : storeSelectedOption
    const handleOptionSelect = _handleOptionSelect || ((strike, type, token) => storeSetSelectedOption({ strike, type, token }))
    const opportunities = latest?.strike_opportunities || []
    const topOpp = latest?.top_opportunity || {}
    const signalDir = topOpp?.signal || latest?.direction || ''
    const signalType = signalDir.endsWith('_CE') ? 'CE' : signalDir.endsWith('_PE') ? 'PE' : null
    // A THETA_* signal is a short position (negative gamma/convexity)
    // regardless of CE/PE side -- unlike a DIRECTIONAL BUY_* signal (long,
    // positive convexity). CE/PE alone doesn't determine convexity sign;
    // long-vs-short does.
    const isThetaSignal = signalDir.startsWith('THETA')

    const ranked = !opportunities || opportunities.length === 0 ? [] : [...opportunities]
        .map(opp => ({
            ...opp,
            coherenceScore: opp.confidence || opp.total_oi_score || 0,
            isMatchingSide: signalType ? opp.type === signalType : true,
        }))
        .sort((a, b) => {
            if (a.isMatchingSide !== b.isMatchingSide) return a.isMatchingSide ? -1 : 1
            return b.coherenceScore - a.coherenceScore
        })
        .map((opp, i) => ({ ...opp, convexityRank: i + 1 }))

    const getRankColor = (rank) => {
        if (rank <= 2) return 'var(--color-accent)'
        if (rank <= 5) return 'var(--color-accent-blue)'
        if (rank <= 8) return 'var(--color-warning)'
        return 'var(--text-muted)'
    }

    return (
        <div className="glass-panel panel panel--snug" style={{ overflowX: 'auto' }}>
            <div style={{
                fontSize: 'var(--type-micro)',
                color: 'var(--text-muted)',
                marginBottom: '0.5rem',
                padding: '0 0.25rem',
                letterSpacing: '0.4px'
            }}>
                Convexity Alignment Matrix
                <span style={{ float: 'right', fontFamily: 'var(--font-mono)', fontSize: 'var(--type-label)', color: 'var(--text-muted)' }}>
                    {clock.toLocaleTimeString()}
                </span>
            </div>
            {ranked.length > 0 ? (
                <table style={{
                    width: '100%',
                    borderCollapse: 'separate',
                    borderSpacing: '0 2px',
                    fontSize: 'var(--type-sm)'
                }}>
                    <thead>
                        <tr>
                            <th style={thStyle}>Strike</th>
                            <th style={{ ...thStyle, textAlign: 'right' }}>Delta</th>
                            <th style={thStyle}>Coherence</th>
                            <th style={thStyle}>Classification</th>
                            <th style={{ ...thStyle, textAlign: 'center' }}>Rank</th>
                        </tr>
                    </thead>
                    <tbody>
                        {ranked.map((opp, idx) => {
                            const isCe = opp.type === 'CE'
                            const barColor = isCe ? 'var(--instrument-call)' : 'var(--instrument-put)'
                            const actionColor = isCe ? 'var(--instrument-call)' : 'var(--instrument-put)'
                            // Convexity sign follows long/short, not CE/PE side. Only the
                            // matching-side row (the one the active signal actually refers
                            // to) has a known long/short direction; other rows fall back to
                            // the CE/PE-only label since their direction isn't determinable here.
                            const classification = opp.isMatchingSide && isThetaSignal
                                ? (isCe ? 'Dn. Convexity (Short Call)' : 'Pos. Convexity (Short Put)')
                                : (isCe ? 'Pos. Convexity' : 'Dn. Convexity')
                            const isSelected = selectedOption?.strike === opp.strike && selectedOption?.type === opp.type

                            return (
                                <tr
                                    key={idx}
                                    onClick={() => handleOptionSelect(opp.strike, opp.type, opp.token)}
                                    style={{
                                        background: isSelected ? 'rgba(74, 127, 179, 0.06)' : 'transparent',
                                        cursor: 'pointer',
                                        borderRadius: '4px'
                                    }}
                                    onMouseEnter={(e) => { if (!isSelected) e.currentTarget.style.background = 'rgba(255,255,255,0.02)' }}
                                    onMouseLeave={(e) => { if (!isSelected) e.currentTarget.style.background = 'transparent' }}
                                >
                                    <td style={{ ...tdStyle, fontFamily: 'var(--font-mono)', fontWeight: '700', fontSize: 'var(--type-label)' }}>
                                        {opp.strike}
                                        <span style={{
                                            marginLeft: '3px',
                                            fontSize: 'var(--type-micro)',
                                            color: isCe ? 'var(--instrument-call)' : 'var(--instrument-put)',
                                            fontWeight: '600'
                                        }}>
                                            {opp.type}
                                        </span>
                                    </td>
                                    <td style={{ ...tdStyle, fontFamily: 'var(--font-mono)', textAlign: 'right', color: 'var(--text-muted)' }}>
                                        {(opp.delta ?? 0).toFixed(2)}
                                    </td>
                                    <td style={tdStyle}>
                                        <div style={{ display: 'flex', alignItems: 'center', gap: '4px' }}>
                                            <span style={{
                                                width: '24px',
                                                fontWeight: '700',
                                                fontSize: 'var(--type-sm)',
                                                fontFamily: 'var(--font-mono)',
                                                textAlign: 'right'
                                            }}>
                                                {opp.coherenceScore.toFixed(0)}
                                            </span>
                                            <div className="confidence-bar-bg" style={{ flex: 1, maxWidth: '60px', height: '3px' }}>
                                                <div className="confidence-bar-fill" style={{
                                                    width: `${Math.min(100, opp.coherenceScore)}%`,
                                                    height: '100%',
                                                    background: barColor,
                                                    borderRadius: '2px'
                                                }} />
                                            </div>
                                        </div>
                                    </td>
                                    <td style={{ ...tdStyle, fontWeight: '600', color: actionColor, fontSize: 'var(--type-micro)' }}>
                                        {classification}
                                    </td>
                                    <td style={{ ...tdStyle, textAlign: 'center' }}>
                                        <span style={{
                                            display: 'inline-flex',
                                            alignItems: 'center',
                                            justifyContent: 'center',
                                            width: '18px',
                                            height: '18px',
                                            borderRadius: '3px',
                                            fontSize: 'var(--type-micro)',
                                            fontWeight: '700',
                                            fontFamily: 'var(--font-mono)',
                                            background: `color-mix(in srgb, ${getRankColor(opp.convexityRank)} 8%, transparent)`,
                                            color: getRankColor(opp.convexityRank),
                                            border: `1px solid color-mix(in srgb, ${getRankColor(opp.convexityRank)} 15%, transparent)`
                                        }}>
                                            {opp.convexityRank}
                                        </span>
                                    </td>
                                </tr>
                            )
                        })}
                    </tbody>
                </table>
            ) : (
                <div style={{
                    display: 'flex', alignItems: 'center', justifyContent: 'center',
                    minHeight: '100px', fontSize: 'var(--type-label)', color: 'var(--text-muted)',
                    fontFamily: 'var(--font-mono)', letterSpacing: '0.04em'
                }}>
                    waiting for market data
                </div>
            )}
        </div>
    )
}

const thStyle = {
    padding: '0.3rem 0.4rem',
    fontSize: 'var(--type-label)',
    color: 'var(--text-muted)',
    fontWeight: '500',
    letterSpacing: '0.3px',
    textAlign: 'left',
    borderBottom: '1px solid rgba(255,255,255,0.06)'
}

const tdStyle = {
    padding: '0.25rem 0.4rem',
    borderBottom: '1px solid rgba(255,255,255,0.03)',
    verticalAlign: 'middle'
}
