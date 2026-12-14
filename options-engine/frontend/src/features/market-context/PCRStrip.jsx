import React from 'react'
import useMarketStore from '../../stores/marketStore'
import useSignalStore from '../../stores/signalStore'

export default function PCRStrip({ status: _status, latest: _latest }) {
    const storeStatus = useMarketStore()
    const storeLatest = useSignalStore(s => s.latest)
    const status = _status?.breakdown ? _status : storeStatus
    const latest = _latest?.breakdown ? _latest : storeLatest
    const pcr = status?.breakdown?.weighted_pcr || latest?.breakdown?.weighted_pcr || {}
    const skewDir = pcr.skew_direction || '--'
    const putOI = pcr.put_weighted_oi || pcr.atm_put_oi || 0
    const callOI = pcr.call_weighted_oi || pcr.atm_call_oi || 0
    const weighted = pcr.weighted_pcr || 0
    const concPct = status?.oi_microstructure?.concentration_pct
    const concLabel = concPct != null && concPct > 0
        ? concPct >= 10 ? 'HIGH' : concPct >= 5 ? 'MEDIUM' : 'LOW'
        : null

    const skewColor = skewDir === 'BULLISH' ? 'var(--signal-bullish)' : skewDir === 'BEARISH' ? 'var(--signal-bearish)' : '#94A3B8'

    const fmtOI = (v) => {
        if (!v) return '--'
        const m = v / 1000000
        return m >= 1 ? `${m.toFixed(1)}M` : `${(v / 1000).toFixed(1)}K`
    }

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
            {/* PCR Skew */}
            <div style={{ display: 'flex', alignItems: 'center', gap: '0.35rem', flex: 1, justifyContent: 'center' }}>
                <span className="label-sm">PCR Skew</span>
                <span className="val-lg" style={{ color: skewColor }}>{skewDir}</span>
            </div>

            <span className="divider-v" aria-hidden="true" />

            {/* Put OI */}
            <div style={{ display: 'flex', alignItems: 'center', gap: '0.35rem', flex: 1, justifyContent: 'center' }}>
                <span className="label-sm">Put OI</span>
                <span className="val-lg" style={{ color: 'var(--instrument-put)' }}>{fmtOI(putOI)}</span>
            </div>

            <span className="divider-v" aria-hidden="true" />

            {/* Call OI */}
            <div style={{ display: 'flex', alignItems: 'center', gap: '0.35rem', flex: 1, justifyContent: 'center' }}>
                <span className="label-sm">Call OI</span>
                <span className="val-lg" style={{ color: 'var(--instrument-call)' }}>{fmtOI(callOI)}</span>
            </div>

            <span className="divider-v" aria-hidden="true" />

            {/* Weighted */}
            <div style={{ display: 'flex', alignItems: 'center', gap: '0.35rem', flex: 1, justifyContent: 'center' }}>
                <span className="label-sm">Weighted</span>
                <span className="val-lg" style={{ color: weighted > 1.2 ? 'var(--signal-bullish)' : weighted < 0.8 ? 'var(--signal-bearish)' : '#E2E8F0' }}>{weighted.toFixed(2)}</span>
            </div>

            <span className="divider-v" aria-hidden="true" />

            {/* Concentration */}
            <div style={{ display: 'flex', alignItems: 'center', gap: '0.35rem', flex: 1, justifyContent: 'center' }}>
                <span className="label-sm">Concentration</span>
                <span style={{ fontFamily: 'var(--font-mono)', fontSize: 'var(--type-label)', fontWeight: 500, color: 'var(--color-warning)' }}>
                    {concLabel ? `${concPct.toFixed(1)}% ${concLabel}` : '--'}
                </span>
            </div>
        </div>
    )
}
