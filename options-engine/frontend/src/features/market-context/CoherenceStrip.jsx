import React from 'react'
import useMarketStore from '../../stores/marketStore'
import useSignalStore from '../../stores/signalStore'

const strengthColor = {
    VERY_SHARP: 'var(--color-accent-blue)',
    SHARP: 'var(--color-accent)',
    MODERATE: 'var(--color-warning)',
    WEAK: 'var(--text-muted)',
    NONE: 'var(--text-muted)'
}

const vixColorMap = (vix) => {
    if (vix > 25) return '#DD6B20'
    if (vix > 20) return 'var(--color-warning)'
    if (vix > 15) return 'var(--color-accent)'
    return 'var(--color-accent-blue)'
}

export default function CoherenceStrip({ status: _status, latest: _latest }) {
    const storeStatus = useMarketStore()
    const storeLatest = useSignalStore(s => s.latest)
    const status = _status?.trend_strength ? _status : storeStatus
    const latest = _latest?.total_score ? _latest : storeLatest

    const trendStrength = status?.trend_strength || 'NONE'
    const isConfirmed = status?.is_confirmed || false
    const strengthLabel = trendStrength.replace(/_/g, ' ').toLowerCase()
    const sColor = strengthColor[trendStrength] || 'var(--text-muted)'
    const adx15 = status?.adx_15m || 0
    const adx5 = status?.adx_5m || 0

    const exhaustion = status?.exhaustion || {}
    const hasExhaustion = exhaustion.status === 'EXHAUSTION'
    const exhLabel = hasExhaustion ? (exhaustion.risk_description || 'Exhaustion') : 'CLEAR'
    const exhColor = hasExhaustion ? 'var(--color-warning)' : 'var(--color-accent-blue)'

    const vix = status?.vix || 0
    const vixCtx = status?.vix_context || {}
    const vixTrend = vixCtx.vix_trend || '--'
    const vixLevel = vixCtx.vix_level || (vix > 0 ? (vix < 12 ? 'LOW' : vix < 18 ? 'NORMAL' : vix < 25 ? 'HIGH' : 'ELEVATED') : '--')
    const vixColor = vixColorMap(vix)

    return (
        <div style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-evenly',
            height: '48px',
            background: 'var(--color-bg-primary)',
            border: '1px solid var(--color-border)',
            borderRadius: '10px',
            padding: '0 0.5rem',
            overflow: 'hidden'
        }}>
            {/* Structure Coherence + ADX */}
            <div style={{ display: 'flex', alignItems: 'center', gap: '0.35rem', flex: 1, justifyContent: 'center' }}>
                <span className="label-sm">Structure Coherence</span>
                <span className="val-lg" style={{ color: sColor, textTransform: 'capitalize' }}>{strengthLabel}</span>
                <span style={{ fontSize: 'var(--type-micro)', color: '#94A3B8', fontWeight: 400, fontFamily: 'var(--font-mono)' }}>
                    ADX {adx15 > 0 ? adx15.toFixed(1) : '--'} | {adx5 > 0 ? adx5.toFixed(1) : '--'}
                    {isConfirmed ? ' ✓' : ''}
                </span>
            </div>

            <span className="divider-v" aria-hidden="true" />

            {/* Exhaustion Monitor */}
            <div style={{ display: 'flex', alignItems: 'center', gap: '0.35rem', flex: 1, justifyContent: 'center' }}>
                <span className="label-sm">Exhaustion Monitor</span>
                <span className="val-lg" style={{ color: exhColor }}>{exhLabel}</span>
            </div>

            <span className="divider-v" aria-hidden="true" />

            {/* VIX */}
            <div style={{ display: 'flex', alignItems: 'center', gap: '0.35rem', flex: 1, justifyContent: 'center' }}>
                <span className="label-sm">VIX</span>
                <span className="val-lg" style={{ color: vixColor }}>{vix > 0 ? vix.toFixed(1) : '--'}</span>
                <span style={{ fontSize: 'var(--type-micro)', color: '#94A3B8', fontWeight: 400 }}>{vixLevel}</span>
                {vixTrend !== '--' && (
                    <span style={{ fontSize: 'var(--type-micro)', color: '#94A3B8', fontWeight: 400 }}>→ {vixTrend}</span>
                )}
            </div>
        </div>
    )
}
