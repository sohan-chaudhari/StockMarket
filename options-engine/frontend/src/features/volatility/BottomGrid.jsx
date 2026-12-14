import React from 'react'
import { ResponsiveContainer, ComposedChart, CartesianGrid, XAxis, YAxis, Tooltip, Bar, Line } from 'recharts'
import useMarketStore from '../../stores/marketStore'

export default function BottomGrid({ greeks: _greeks }) {
    const storeStatus = useMarketStore()
    const greeks = _greeks?.length ? _greeks : (storeStatus?.greeks || [])
    return (
        <div className="institutional-surface" style={{ padding: '0.5rem' }}>
            <div className="institutional-label" style={{ fontSize: 'var(--type-micro)', marginBottom: '0.25rem' }}>Opportunity Map</div>
            {greeks.length > 0 ? (
                <ResponsiveContainer width="100%" height={180}>
                    <ComposedChart data={greeks.slice(0, 30)}>
                        <CartesianGrid strokeDasharray="3 3" stroke="rgba(255,255,255,0.05)" />
                        <XAxis dataKey="strikePrice" stroke="#64748B" tick={{ fontSize: 11 }} tickFormatter={v => Math.round(Number(v))} />
                        <YAxis yAxisId="left" stroke="#64748B" tick={{ fontSize: 11 }} />
                        <YAxis yAxisId="right" orientation="right" stroke="rgba(74, 127, 179, 0.6)" tick={{ fontSize: 11 }} />
                        <Tooltip
                            contentStyle={{ background: 'rgba(17, 24, 39, 0.9)', border: '1px solid rgba(255,255,255,0.1)', borderRadius: '8px' }}
                            labelFormatter={v => `Strike ${Math.round(Number(v))}`}
                        />
                        <Bar yAxisId="left" dataKey="tradeVolume" fill="rgba(167, 139, 250, 0.5)" name="Volume" />
                        <Line yAxisId="right" type="monotone" dataKey="delta" stroke="var(--color-accent)" strokeWidth={2} dot={false} name="Delta" />
                    </ComposedChart>
                </ResponsiveContainer>
            ) : (
                <div style={{
                    display: 'flex', alignItems: 'center', justifyContent: 'center',
                    height: '180px', fontSize: 'var(--type-label)', color: 'var(--text-muted)',
                    fontFamily: 'var(--font-mono)', letterSpacing: '0.04em'
                }}>
                    waiting for market data
                </div>
            )}
        </div>
    )
}
