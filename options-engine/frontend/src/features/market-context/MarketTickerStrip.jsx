import React from 'react'
import useMarketStore from '../../stores/marketStore'

const TickerItem = ({ label, value, change }) => {
    const changeColor = change > 0 ? 'var(--signal-bullish)' : change < 0 ? 'var(--signal-bearish)' : 'transparent'
    const changeText = change !== undefined
        ? `${change > 0 ? '+' : ''}${typeof change === 'number' ? change.toFixed(1) : '--'}%`
        : ''
    return (
        <div className="strip-item" style={{ justifyContent: 'center', flex: 1, borderRight: 'none' }}>
            <span style={{ fontFamily: 'var(--font-mono)', fontSize: 'var(--type-label)', color: '#E2E8F0', fontWeight: 600 }}>
                {value}
            </span>
            <span className="label-sm">
                {label}
            </span>
            {changeText && (
                <span style={{ fontFamily: 'var(--font-mono)', fontSize: 'var(--type-micro)', color: changeColor, fontWeight: 500 }}>
                    {changeText}
                </span>
            )}
        </div>
    )
}

export default function MarketTickerStrip({ data: _data, status: _status }) {
    const storeStatus = useMarketStore()
    const data = _data?.sp500 ? _data : (storeStatus.globalMarkets || {})
    const status = _status?.nifty !== undefined ? _status : storeStatus
    const items = [
        { label: 'S&P', value: data?.sp500 > 0 ? data.sp500.toLocaleString() : '--', change: data?.sp500_change },
        { label: 'NASDAQ', value: data?.nasdaq > 0 ? data.nasdaq.toLocaleString() : '--', change: data?.nasdaq_change },
        { label: 'DOW', value: data?.dowjones > 0 ? data.dowjones.toLocaleString() : '--', change: data?.dowjones_change },
        { label: 'BRENT', value: data?.brent_crude > 0 ? `$${data.brent_crude.toFixed(1)}` : '--', change: data?.brent_crude_change },
        { label: 'NIFTY FUT', value: status?.gift_nifty_ltp > 1000 ? status.gift_nifty_ltp.toLocaleString() : '--', change: status?.gift_nifty_change }
    ]

    return (
        <div style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-evenly',
            height: '44px',
            background: 'var(--color-bg-primary)',
            border: '1px solid var(--color-border)',
            borderRadius: '10px',
            padding: '0 0.5rem',
            overflow: 'hidden'
        }}>
            {items.map((item, i) => (
                <React.Fragment key={item.label}>
                    <TickerItem label={item.label} value={item.value} change={item.change} />
                    {i < items.length - 1 && (
                        <span className="divider-v" aria-hidden="true" />
                    )}
                </React.Fragment>
            ))}
        </div>
    )
}
