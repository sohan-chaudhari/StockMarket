import React, { useMemo } from 'react'
import { OptionsChart } from '../chart-engine/OptionsChart'
import { TuesdayDecayProjector } from '../opportunity-map/TuesdayDecayProjector'
import useMarketStore from '../../stores/marketStore'
import useSignalStore from '../../stores/signalStore'
import useUIStore from '../../stores/uiStore'

export default function StructureEnginePanel({
    instruments: _instruments, signals: _signals, isLoadingData,
    latest: _latest, selectedOption: _selectedOption,
    handleOptionSelect, activeTab, status: _status, chartResetKey = 0
}) {
    const mkt = useMarketStore()
    const sig = useSignalStore()
    const loading = useUIStore(s => s.isLoadingData)
    const loadingSymbol = useMarketStore(s => s.symbol)

    const instruments = _instruments?.symbol ? _instruments : mkt.instruments
    const signals = _signals?.latest ? _signals : sig
    const status = _status?.nifty !== undefined ? _status : mkt
    const latest = _latest?.total_score ? _latest : sig.latest
    const selectedOption = _selectedOption?.strike ? _selectedOption : null

    const oiWalls = useMemo(() => ({
        call_walls: status?.oi_microstructure?.call_walls || [],
        put_walls: status?.oi_microstructure?.put_walls || [],
        liquidity_pockets: status?.oi_microstructure?.liquidity_pockets || [],
    }), [status?.oi_microstructure?.call_walls, status?.oi_microstructure?.put_walls, status?.oi_microstructure?.liquidity_pockets])
    return (
        <>
            {/* ── Options Chart ── */}
            <div style={{ minHeight: '520px' }}>
            {(selectedOption && signals.options_smc && signals.options_smc[selectedOption.token]) ? (
                <OptionsChart
                    symbol={`${instruments.symbol} ${selectedOption.strike} ${selectedOption.type}`}
                    title="SMC Premium Structure (5m streaming)"
                    ohlcData={signals.options_smc[selectedOption.token].ohlc}
                    resetKey={chartResetKey}
                    smcData={signals.options_smc[selectedOption.token]}
                    oiWallData={oiWalls}
                    loading={loading}
                    loadingSymbol={loadingSymbol}
                />
            ) : (
                <OptionsChart
                    symbol={loadingSymbol}
                    title={`Institutional ${loadingSymbol} Structure (5m Streaming)`}
                    ohlcData={signals.index_ohlc || []}
                    ohlcRev={signals.index_ohlc_rev || 0}
                    resetKey={chartResetKey}
                    smcData={{ ...signals.index_smc, global_smc: signals.global_smc }}
                    oiWallData={oiWalls}
                    loading={loading}
                    loadingSymbol={loadingSymbol}
                />
            )}
            </div>

            {/* ── Tuesday Expiry Theta Decay Panel ── */}
            <TuesdayDecayProjector status={status} />
        </>
    )
}

