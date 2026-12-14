import React from 'react'
import useMarketStore from '../../stores/marketStore'

export default function FlowStrip({ status: _status }) {
    const storeStatus = useMarketStore()
    const status = _status?.fii_data ? _status : storeStatus
    const iflow = status.institutional_flow || {}
    const fii = status.fii_data || {}
    const cash = fii.cash || {}
    const optOI = fii.options_oi || {}
    const futOI = fii.futures_oi || {}
    const fiiCash = fii.fii_index_futures_cr || 0

    const fiiNet = cash.fii_net || cash.fii_net_cr || 0
    const diiNet = cash.dii_net || cash.dii_net_cr || 0
    const fiiCallLong = optOI.fii?.call_long || 0
    const fiiPutLong = optOI.fii?.put_long || 0
    const fiiLong = futOI.fii?.fut_long || 0
    const fiiShort = futOI.fii?.fut_short || 0

    const score = iflow.score || 0
    const alignment = iflow.flow_alignment || '--'
    const alColor = alignment === 'STRONG' ? 'var(--color-accent-blue)' : alignment === 'ALIGNED' ? 'var(--color-accent-blue)' : alignment === 'CONFLICT' ? '#DD6B20' : 'var(--color-warning)'

    const mkLabel = (val, pos, neg) => val > 0 ? pos : val < 0 ? neg : 'Neutral'

    const fiiDescr = Math.abs(fiiNet) > 500 ? mkLabel(fiiNet, 'Heavy Positive', 'Heavy Negative')
                    : Math.abs(fiiNet) > 100 ? mkLabel(fiiNet, 'Positive', 'Negative') : 'Neutral'
    const diiDescr = Math.abs(diiNet) > 300 ? mkLabel(diiNet, 'Absorbing', 'Distributing')
                    : Math.abs(diiNet) > 50 ? mkLabel(diiNet, 'Positive Flow', 'Negative Flow') : 'Neutral'
    const futDescr = Math.abs(fiiCash) > 800 ? mkLabel(fiiCash, 'Strong Long', 'Strong Short')
                    : Math.abs(fiiCash) > 400 ? mkLabel(fiiCash, 'Long Bias', 'Short Bias') : 'Flat'
    const optDescr = fiiCallLong > fiiPutLong * 1.2 ? 'Call Heavy' : fiiPutLong > fiiCallLong * 1.2 ? 'Put Heavy' : 'Balanced'

    const fiiLabel = fiiNet > 0 ? `+${fiiNet.toFixed(0)}cr` : `${fiiNet.toFixed(0)}cr`
    const diiLabel = diiNet > 0 ? `+${diiNet.toFixed(0)}cr` : `${diiNet.toFixed(0)}cr`

    const items = [
        { label: 'FII', value: fiiLabel, descr: fiiDescr, color: fiiNet > 0 ? 'var(--signal-bullish)' : 'var(--signal-bearish)' },
        { label: 'DII', value: diiLabel, descr: diiDescr, color: diiNet > 0 ? 'var(--signal-bullish)' : 'var(--signal-bearish)' },
        { label: 'OI', value: optDescr, descr: '', color: fiiCallLong > fiiPutLong * 1.2 ? 'var(--signal-bullish)' : fiiPutLong > fiiCallLong * 1.2 ? 'var(--signal-bearish)' : 'var(--text-muted)' },
        { label: 'Futures', value: futDescr, descr: '', color: fiiCash < 0 ? 'var(--signal-bearish)' : fiiCash > 0 ? 'var(--signal-bullish)' : 'var(--text-muted)' },
    ]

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
            {items.map((item, i) => (
                <React.Fragment key={item.label}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '0.35rem', flex: 1, justifyContent: 'center' }}>
                        <span className="label-sm">{item.label}</span>
                        <span className="val-lg" style={{ color: item.color }}>{item.value}</span>
                        {item.descr && (
                            <span style={{ fontSize: 'var(--type-micro)', color: '#94A3B8', fontWeight: 400 }}>({item.descr})</span>
                        )}
                    </div>
                    {i < items.length - 1 && (
                        <span className="divider-v" aria-hidden="true" />
                    )}
                </React.Fragment>
            ))}
            <span className="divider-v" aria-hidden="true" />
            <div style={{ display: 'flex', alignItems: 'center', gap: '0.3rem', flexShrink: 0, paddingLeft: '0.5rem' }}>
                <span className="label-sm">Flow</span>
                <span style={{ fontFamily: 'var(--font-mono)', fontSize: 'var(--type-body)', fontWeight: 600, color: alColor }}>{score}<span style={{ fontSize: 'var(--type-micro)', color: 'var(--text-muted)', fontWeight: 400 }}>/30</span></span>
            </div>
        </div>
    )
}
