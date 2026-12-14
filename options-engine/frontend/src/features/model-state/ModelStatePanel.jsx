import React from 'react'
import useMarketStore from '../../stores/marketStore'
import useSignalStore from '../../stores/signalStore'

const tierConfig = {
    SNIPE: { label: 'Snipe', color: 'var(--color-accent-blue)' },
    TIER_1_SNIPE: { label: 'Snipe', color: 'var(--color-accent-blue)' },
    THETA: { label: 'Theta', color: 'var(--color-warning)' },
    TIER_0_THETA: { label: 'Theta', color: 'var(--color-warning)' },
    STANDARD: { label: 'Standard', color: 'var(--color-accent-blue)' },
    TIER_2_STANDARD: { label: 'Standard', color: 'var(--color-accent-blue)' },
    NO_TRADE: { label: 'Observation State', color: '#718096' },
    TIER_3_NO_TRADE: { label: 'Observation State', color: '#718096' },
    NONE: { label: '--', color: 'var(--text-muted)' }
}
const tierColors = ['var(--color-accent)', 'var(--color-accent-blue)', 'var(--color-warning)', '#94A3B8', 'var(--color-accent)']
const tierMax = [30, 35, 38, 30, 10, 5, 8, 5]

const zoneMid = (l) => l?.zone_top != null && l?.zone_bottom != null
    ? (l.zone_top + l.zone_bottom) / 2
    : l?.top != null && l?.bottom != null
    ? (l.top + l.bottom) / 2
    : l?.zone_top ?? l?.zone_bottom ?? l?.top ?? l?.bottom ?? l?.level ?? null

export default function ModelStatePanel({ latest: _latest, status: _status }) {
    const storeStatus = useMarketStore()
    const storeLatest = useSignalStore(s => s.latest)
    const s = _status?.nifty !== undefined ? _status : storeStatus
    const latest = _latest?.total_score ? _latest : storeLatest
    const status = s

    const tier = latest?.tier || status?.signal_tier || 'NONE'
    const tierStyle = tierConfig[tier] || tierConfig.NONE
    const coherence = latest?.total_score ?? status?.confidence ?? 0
    const regimeName = status?.regime || '--'
    const bd = status?.breakdown || {}
    const ep = status?.entry_prices || {}
    const entries = ep?.entries || {}
    const es = status?.exit_strategy || {}
    const entryRec = latest?.breakdown?.entry_recommendation || {}
    // 2026-07-15: OI/Flow hard floor (DIRECTIONAL only) overrides the plain
    // TRADE/SKIP badge with the real reason — coherence score above stays
    // visible either way, only the badge changes.
    const oiFlowBlockReason = latest?.oi_flow_block_reason || null
    const recLabel = oiFlowBlockReason || entryRec.entry_recommendation || ""
    const recRR = entryRec.risk_reward_ratio || 0
    const topOpp = latest?.top_opportunity || {}
    const actualSignal = latest?.signal || 'NO_SIGNAL'
    const isActiveSignal = ['BUY_CE', 'BUY_PE', 'THETA_CE', 'THETA_PE'].includes(actualSignal)
    const signalDir = isActiveSignal ? actualSignal : ''
    const isConvexUp = signalDir === 'BUY_CE'
    const isThetaSignal = signalDir === 'THETA_CE' || signalDir === 'THETA_PE'
    const signalOptType = signalDir.endsWith('_CE') ? 'CE' : signalDir.endsWith('_PE') ? 'PE' : ''
    // Theta Harvest reuses the tradeType axis's gold — it isn't a directional
    // convexity bet like BUY_CE/BUY_PE, it's a premium-selling position.
    const convexityLabel = isConvexUp ? 'Pos. Convexity' : signalDir === 'BUY_PE' ? 'Dn. Convexity' : isThetaSignal ? 'Theta Harvest' : '--'
    const convexityColor = isConvexUp ? 'var(--instrument-call)' : isThetaSignal ? 'var(--color-warning)' : 'var(--instrument-put)'
    const convexityStrike = isActiveSignal ? (topOpp?.strike || (latest?.ce_strike || latest?.pe_strike) || '--') : ''
    const tradeType = latest?.trade_type || status?.trade_type || null
    const tradeTypeColor = tradeType === 'DIRECTIONAL' ? 'var(--color-accent)' : tradeType === 'THETA' ? 'var(--color-warning)' : 'var(--text-muted)'
    const strikeDistance = latest?.strike_distance || status?.strike_distance || null

    const oiScore = bd.oi_score ?? 0
    const regimeScore = bd.regime ?? 0
    const flowScore = bd.inst_flow ?? 0
    const ivCtx = bd.iv_context || null
    const structQual = bd.structure_quality ?? 0
    const structBoost = structQual >= 70 ? 10 : structQual >= 40 ? 5 : 0
    const actualIvScore = bd.iv_score ?? Math.max(0, (bd.base_score ?? 0) - oiScore - regimeScore - flowScore - (bd.price_score ?? 0) - (bd.mtf_score ?? 0))
    const priceScore = bd.price_score ?? 0
    const mtfScore = bd.mtf_score ?? 0

    const ngeRegime      = bd.nge_regime          ?? 'NEUTRAL'
    const regimeScoreRaw = bd.regime_score_raw   ?? regimeScore   // regime before NGE adjustment
    const futOiPattern   = bd.futures_oi_pattern ?? 'NEUTRAL'
    const futOiPts       = bd.futures_oi_pts     ?? 0
    const futOiReady     = bd.futures_oi_ready   ?? false         // false = warming up (<4 min)
    const basisZscore    = bd.basis_zscore       ?? null
    const basisPts       = bd.basis_pts          ?? 0

    const ngeColor = ngeRegime === 'MOMENTUM' ? 'var(--signal-bullish)' : ngeRegime === 'MEAN_REV' ? 'var(--signal-bearish)' : 'var(--signal-neutral)'
    const ngeImpact = regimeScore - regimeScoreRaw   // negative for MEAN_REV, positive for MOMENTUM
    const ngeImpactRounded = Math.round(ngeImpact * 100) / 100
    const ngeImpactStr = ngeImpactRounded !== 0 ? ` (${ngeImpactRounded > 0 ? '+' : ''}${ngeImpactRounded})` : ''
    const ngeLabel = ngeRegime === 'MOMENTUM'
        ? `MOMENTUM ×1.15${ngeImpactStr}`
        : ngeRegime === 'MEAN_REV'
        ? `MEAN-REV ×0.85${ngeImpactStr}`
        : 'NEUTRAL'
    const futOiColor = futOiPts > 0 ? 'var(--signal-bullish)' : futOiPts < 0 ? 'var(--signal-bearish)' : 'var(--signal-neutral)'
    const futOiLabel = !futOiReady
        ? '...'
        : (futOiPattern === 'NEUTRAL' || !futOiPattern)
        ? 'NEUTRAL'
        : `${futOiPattern.replace(/_/g, ' ')} ${futOiPts > 0 ? '+' : ''}${futOiPts}`
    const basisColor = basisPts > 0 ? 'var(--signal-bullish)' : basisPts < 0 ? 'var(--signal-bearish)' : 'var(--signal-neutral)'
    const basisLabel = basisZscore !== null ? `z=${basisZscore.toFixed(1)}  ${basisPts >= 0 ? '+' : ''}${basisPts}` : '--'

    const recomputed = oiScore + regimeScore + flowScore + actualIvScore + priceScore + mtfScore
    const afterAdj = Math.min(100, Math.max(0, recomputed + structBoost))
    const activeEntryKey = ep?.active_entry || 'optimal'
    const entryKeys = ['optimal', 'chase', 'pullback']
    const entryLabels = ['Optimal', 'Chase', 'Pullback']
    // 2026-11-03: entry_prices are preserved across cycles by the engine, so a
  // NO_SIGNAL model kept showing a previous setup's Optimal/Chase/Pullback
  // premiums ("there is no signal but prices are still coming up"). Only show a
  // tier when there is an active signal behind it.
  const hasEntries = isActiveSignal && entries.optimal?.price > 0

    const fvgs = isActiveSignal ? (es.fvg_targets || []) : []
    // 2026-11-03: exit_strategy is preserved across cycles by the engine, so a
    // HOLD/observation model kept rendering the previous setup's entry price,
    // live premium, invalidity and target tiers. Everything price-bearing is
    // gated on an active signal now.
    const currentPremium = isActiveSignal && es.entry_price > 0
        ? es.entry_price * (1 + (es.current_pnl_pct || 0) / 100)
        : 0
    const niftySpot = status?.nifty || 0
    const targets = isActiveSignal ? (es.targets || []) : []
    const allTargetsAchieved = isActiveSignal ? (es.all_targets_achieved || false) : false
    const keyLevels = status?.key_levels?.levels || []

    const isPutSide = fvgs[0]?.fvg_type === 'BEARISH' || latest?.top_opportunity?.type === 'PE'
    const hasBullishFvg = fvgs.some(f => f.fvg_type === 'BULLISH')
    const showObs = isPutSide && !hasBullishFvg

    const obsBelow = keyLevels
        .filter(l => (l.type === 'ORDER_BLOCK_BULL' || l.type === 'ORDER_BLOCK_BEAR') && zoneMid(l) != null && zoneMid(l) < niftySpot)
        .sort((a, b) => Math.abs(zoneMid(a) - niftySpot) - Math.abs(zoneMid(b) - niftySpot))
        .slice(0, 4)

    const breakItems = [
        { label: 'OI',        value: oiScore > 0 ? `${oiScore.toFixed(0)}/${tierMax[0]}` : '--',        color: tierColors[0], raw: oiScore },
        { label: 'Regime',    value: regimeScore > 0 ? `${regimeScore.toFixed(0)}/${tierMax[1]}` : '--', color: tierColors[1], raw: regimeScore },
        { label: 'Flow',      value: flowScore > 0 ? `${flowScore.toFixed(0)}/${tierMax[2]}` : '--',     color: tierColors[2], raw: flowScore },
        { label: 'IV',        value: actualIvScore > 0 ? `${actualIvScore.toFixed(0)}/${tierMax[3]}` : '--', color: tierColors[3], raw: actualIvScore },
        { label: 'Structure', value: structQual > 0 ? `+${structBoost}` : '--',                          color: tierColors[4], raw: structBoost },
        { label: 'NGE',       value: ngeLabel,   color: ngeColor,   raw: Math.abs(ngeImpact) },
        { label: 'Fut OI',    value: futOiLabel, color: futOiColor, raw: Math.abs(futOiPts) },
        { label: 'Basis',     value: basisLabel, color: basisColor, raw: Math.abs(basisPts) },
    ]

    const allAlerts = [
        ...(latest?.institutional_flow?.alerts || []),
        ...(status?.exhaustion?.status === 'EXHAUSTION' ? [`⚠ ${status.exhaustion.risk_description}`] : []),
        ...(status?.exhaustion?.status === 'TRENDING' ? [`📈 ${status.exhaustion.risk_description}`] : []),
        ...(status?.exhaustion?.status === 'RANGING' ? [`📊 ${status.exhaustion.risk_description}`] : [])
    ].slice(0, 3)

    const isStale = latest?.is_stale || false
    const staleAge = useSignalStore(s => s.stale_age_minutes) || 0

    return (
        <div className="institutional-surface" style={{ padding: '0.6rem', fontSize: 'var(--type-label)', height: '100%', display: 'flex', flexDirection: 'column' }}>
            {isStale && (
                <div style={{ padding: '0.2rem 0.4rem', marginBottom: '0.3rem', background: 'rgba(201, 180, 115, 0.12)', borderRadius: '3px', fontSize: 'var(--type-micro)', color: 'var(--color-warning)', border: '1px solid rgba(201, 180, 115, 0.2)', textAlign: 'center' }}>
                    ⚠ Engine stalled — no cycle in {staleAge > 0 ? `${staleAge.toFixed(0)}m` : ''}
                </div>
            )}
            {/* Section 1: Model State + Score Breakdown */}
            <div style={{ marginBottom: '0.35rem' }}>
                <div style={{ fontSize: 'var(--type-label)', color: 'var(--text-muted)', letterSpacing: '0.06em', textTransform: 'uppercase', fontWeight: 500, marginBottom: '0.2rem' }}>Model State</div>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '0.25rem' }}>
                    <span style={{
                        display: 'inline-block', padding: '1px 6px', borderRadius: '3px',
                        fontSize: 'var(--type-label)', fontWeight: 500,
                        background: `color-mix(in srgb, ${tierStyle.color} 8%, transparent)`, color: tierStyle.color,
                        border: `1px solid color-mix(in srgb, ${tierStyle.color} 19%, transparent)`, fontFamily: 'var(--font-mono)'
                    }}>
                        {tierStyle.label}
                    </span>
                    {tradeType && (
                        <span style={{
                            display: 'inline-block', padding: '1px 6px', borderRadius: '3px',
                            fontSize: 'var(--type-micro)', fontWeight: 500, marginLeft: '4px',
                            background: `color-mix(in srgb, ${tradeTypeColor} 8%, transparent)`, color: tradeTypeColor,
                            border: `1px solid color-mix(in srgb, ${tradeTypeColor} 19%, transparent)`, fontFamily: 'var(--font-mono)'
                        }}>
                            {tradeType}{strikeDistance ? ` · ${strikeDistance}` : ''}
                        </span>
                    )}
                    <span style={{ fontFamily: 'var(--font-mono)', fontSize: 'var(--type-sm)', color: 'var(--text-muted)', fontWeight: 500 }}>{regimeName}</span>
                </div>

                {isActiveSignal && convexityStrike ? (
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '2px 0', marginBottom: '0.2rem' }}>
                        <span style={{ fontSize: 'var(--type-label)', color: 'var(--text-muted)', letterSpacing: '0.04em', textTransform: 'uppercase', fontWeight: 500 }}>
                            {convexityLabel}
                        </span>
                        <span style={{ fontFamily: 'var(--font-mono)', fontSize: 'var(--type-body)', fontWeight: 600, color: convexityColor }}>
                            {convexityStrike}
                            <span style={{ fontSize: 'var(--type-micro)', color: '#94A3B8', marginLeft: '3px' }}>{signalOptType}</span>
                        </span>
                    </div>
                ) : (
                    <div style={{ display: 'flex', justifyContent: 'center', alignItems: 'center', padding: '0.3rem 0', marginBottom: '0.2rem', fontSize: 'var(--type-label)', color: 'var(--text-muted)', fontFamily: 'var(--font-mono)' }}>
                        No active opportunity
                    </div>
                )}

                <div style={{ display: 'flex', alignItems: 'baseline', gap: '0.3rem', marginBottom: '0.35rem' }}>
                    <span style={{ fontFamily: 'var(--font-mono)', fontSize: '1.2rem', fontWeight: 600, color: coherence >= 70 ? 'var(--color-accent-blue)' : coherence >= 40 ? 'var(--color-warning)' : 'var(--text-muted)' }}>
                        {coherence > 0 ? coherence.toFixed(0) : '--'}
                    </span>
                    <span style={{ fontSize: 'var(--type-label)', color: 'var(--text-muted)', fontWeight: 500, textTransform: 'uppercase', letterSpacing: '0.04em' }}>/ 100 Coherence</span>
                {recLabel && (
                    <div style={{ display: 'flex', alignItems: 'center', gap: '0.2rem', marginBottom: '0.25rem' }}>
                        <span style={{
                            display: 'inline-flex', alignItems: 'center', gap: '0.2rem',
                            padding: '1px 6px', borderRadius: '3px',
                            fontSize: 'var(--type-micro)', fontWeight: 600,
                            color: recLabel === 'TRADE' ? 'var(--color-accent-blue)' : 'var(--color-warning)',
                            background: recLabel === 'TRADE' ? 'rgba(74,127,179,0.1)' : 'rgba(201,180,115,0.1)',
                            border: `1px solid color-mix(in srgb, ${recLabel === 'TRADE' ? 'var(--color-accent-blue)' : 'var(--color-warning)'} 19%, transparent)`,
                            fontFamily: 'var(--font-mono)'
                        }}>
                            {recLabel === 'TRADE' ? '\u2713' : '\u26A0'} {recLabel}
                            <span style={{ color: '#94A3B8', marginLeft: '2px' }}>RR {recRR.toFixed(2)}:1</span>
                        </span>
                    </div>
                )}
                </div>

                <div style={{ display: 'flex', flexDirection: 'column', gap: '3px', marginBottom: '0.15rem' }}>
                    {breakItems.map((item, i) => (
                        <div key={i} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                            <span style={{ fontSize: 'var(--type-label)', color: 'var(--text-muted)', letterSpacing: '0.04em', textTransform: 'uppercase', fontWeight: 500 }}>{item.label}</span>
                            <div style={{ display: 'flex', alignItems: 'center', gap: '0.3rem' }}>
                                <div style={{ width: '60px', height: '5px', background: 'rgba(255,255,255,0.06)', borderRadius: '2px', overflow: 'hidden' }}>
                                    <div style={{ width: `${(item.raw / (tierMax[i] || 1)) * 100}%`, height: '100%', background: item.color, borderRadius: '2px' }} />
                                </div>
                                <span style={{ fontFamily: 'var(--font-mono)', fontSize: 'var(--type-body)', fontWeight: 500, color: item.color }}>{item.value}</span>
                            </div>
                        </div>
                    ))}
                </div>

                <div style={{ fontSize: 'var(--type-label)', color: '#94A3B8' }}>
                    {ivCtx && ivCtx !== 'NORMAL' && ivCtx !== 'LOW_IV' ? `${ivCtx} · ` : ''}
                    {recomputed > 0 ? `Base ${recomputed.toFixed(0)} · +${structBoost} struct · → ${afterAdj.toFixed(0)} adj · smoothed → ${coherence.toFixed(0)}` : '--'}
                </div>
            </div>

            {/* Alerts section — always visible */}
            <div style={{ borderTop: '1px solid rgba(255,255,255,0.04)', paddingTop: '0.3rem', marginBottom: '0.35rem' }}>
                <div style={{ fontSize: 'var(--type-label)', color: 'var(--text-muted)', letterSpacing: '0.06em', textTransform: 'uppercase', fontWeight: 500, marginBottom: '0.2rem' }}>Alerts</div>
                {allAlerts.length > 0 ? allAlerts.map((alert, i) => (
                    <div key={i} style={{ display: 'flex', alignItems: 'flex-start', gap: '0.2rem', fontSize: 'var(--type-micro)', padding: '0.1rem 0.3rem', background: 'rgba(201, 180, 115, 0.05)', borderRadius: '3px', color: 'var(--color-warning)', marginBottom: '2px' }}>
                        <span style={{ width: '4px', height: '4px', borderRadius: '50%', background: 'var(--color-warning)', marginTop: '6px', flexShrink: 0 }} />
                        <span>{typeof alert === 'string' ? alert : alert.text || alert}</span>
                    </div>
                )) : (
                    <span style={{ fontFamily: 'var(--font-mono)', fontSize: 'var(--type-sm)', color: 'var(--text-muted)' }}>No active alerts</span>
                )}
            </div>

            {/* Section 2: OPTIMAL CONVEXITY ZONES (3-tier entry) — always visible */}
            <div style={{ borderTop: '1px solid rgba(255,255,255,0.04)', paddingTop: '0.3rem', marginBottom: '0.35rem' }}>
                <div style={{ fontSize: 'var(--type-label)', color: 'var(--text-muted)', letterSpacing: '0.06em', textTransform: 'uppercase', fontWeight: 500, marginBottom: '0.2rem' }}>Optimal Convexity Zones</div>
                {!hasEntries && (
                    <div style={{ fontFamily: 'var(--font-mono)', fontSize: 'var(--type-label)', color: 'var(--text-muted)', padding: '0.3rem 0' }}>
                        {isActiveSignal
                            ? 'No entry zones computed yet - waiting for a live signal cycle.'
                            : 'No active setup - entry zones withheld.'}
                    </div>
                )}
                {hasEntries && entryKeys.map((k, i) => {
                    const e = entries[k]
                    const isActive = k === activeEntryKey
                    return (
                        <div key={k} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '2px 0' }}>
                            <span style={{ fontSize: 'var(--type-label)', letterSpacing: '0.04em', textTransform: 'uppercase', fontWeight: 500, color: isActive && hasEntries ? '#E2E8F0' : 'var(--text-muted)' }}>
                                {entryLabels[i]}
                                {isActive && hasEntries && <span style={{ fontSize: 'var(--type-micro)', color: 'var(--color-accent-blue)', marginLeft: '3px' }}>●</span>}
                            </span>
                            <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                                <span style={{ fontFamily: 'var(--font-mono)', fontSize: 'var(--type-body)', fontWeight: 600, color: isActive && hasEntries ? 'var(--color-accent-blue)' : 'var(--text-muted)' }}>
                                    {e?.price ? e.price.toFixed(1) : '--'}
                                </span>
                                <span style={{ fontSize: 'var(--type-micro)', color: '#94A3B8' }}>
                                    {e?.discount_pct ? `${e.discount_pct.toFixed(1)}%↓` : '--'}
                                </span>
                                <span style={{ fontSize: 'var(--type-micro)', color: 'var(--text-muted)' }}>
                                    {e?.fill_probability ? `${e.fill_probability}%` : '--'}
                                </span>
                            </div>
                        </div>
                    )
                })}
            </div>

            {/* Section 3: Thesis Framework — always visible */}
            <div style={{ borderTop: '1px solid rgba(255,255,255,0.04)', paddingTop: '0.3rem', marginBottom: '0.35rem' }}>
                {/* 2026-11-02: say what the model priced against. Without this the
                    panel implied liveness while the chain could be hours old. */}
                {latest?.price_provenance?.spot != null && (
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.2rem' }}>
                        <span style={{ fontSize: 'var(--type-micro)', color: 'var(--text-muted)', letterSpacing: '0.04em', textTransform: 'uppercase' }}>Priced against</span>
                        <span style={{ fontFamily: 'var(--font-mono)', fontSize: 'var(--type-micro)', color: 'var(--text-secondary)' }}>
                            spot {Number(latest.price_provenance.spot).toFixed(1)}
                            {latest.price_provenance.spot_source ? ` (${latest.price_provenance.spot_source})` : ''}
                            {isActiveSignal && latest.price_provenance.entry_price_source ? ` · entry ${latest.price_provenance.entry_price_source}` : ''}
                            {isActiveSignal && latest.price_provenance.entry_price_age_secs != null ? ` ${Math.round(latest.price_provenance.entry_price_age_secs)}s` : ''}
                            {latest.signal_age_secs != null ? ` · signal ${Math.round(latest.signal_age_secs)}s` : ''}
                        </span>
                    </div>
                )}
                {/* 2026-11-03: latest_signal is preserved between cycles by design.
                    Say so when the signal is old or the chain is not live, instead
                    of letting a 6-minute-old strike look current. */}
                {(latest?.signal_age_secs > 120
                  || (latest?.chain_state && !['LIVE', 'DEGRADED'].includes(latest.chain_state))) && (
                    <div style={{
                        display: 'flex', gap: '0.3rem', alignItems: 'center',
                        marginBottom: '0.2rem', fontSize: 'var(--type-label)',
                        color: 'var(--color-warning)',
                    }} role="status">
                        ⚠ {latest?.chain_state && !['LIVE', 'DEGRADED'].includes(latest.chain_state)
                            ? `chain ${latest.chain_state}`
                            : 'signal preserved'}
                        {latest?.signal_age_secs != null
                            ? ` · ${Math.round(latest.signal_age_secs)}s old`
                            : ''}
                        {' '}— prices below may be stale
                    </div>
                )}
                <div style={{ fontSize: 'var(--type-label)', color: 'var(--text-muted)', letterSpacing: '0.06em', textTransform: 'uppercase', fontWeight: 500, marginBottom: '0.2rem' }}>Thesis Framework</div>

                {(!isActiveSignal || es.status === 'NO_TRADE') ? (
                    <div style={{
                        display: 'flex', alignItems: 'center', justifyContent: 'center',
                        padding: '0.5rem 0', fontSize: 'var(--type-micro)', color: 'var(--text-muted)',
                        fontFamily: 'var(--font-mono)', letterSpacing: '0.03em'
                    }}>
                        No active trade — market in observation state
                    </div>
                ) : (
                    <>
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.25rem' }}>
                            <span style={{ fontSize: 'var(--type-label)', color: 'var(--text-muted)', letterSpacing: '0.04em', textTransform: 'uppercase', fontWeight: 500 }}>Invalidity</span>
                            <span style={{ fontFamily: 'var(--font-mono)', fontSize: 'var(--type-body)', fontWeight: 600, color: 'var(--signal-bearish)' }}>
                                {es.stop_loss > 0 ? `₹${es.stop_loss.toFixed(1)}` : '--'}
                            </span>
                        </div>
                        {es.invalidity_index_level > 0 && (
                            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.15rem', paddingLeft: '0.5rem' }}>
                                <span style={{ fontSize: 'var(--type-micro)', color: 'var(--text-muted)' }}>NIFTY level</span>
                                <span style={{ fontFamily: 'var(--font-mono)', fontSize: 'var(--type-sm)', fontWeight: 500, color: '#94A3B8' }}>
                                    {es.invalidity_index_level.toFixed(0)}
                                </span>
                            </div>
                        )}
                        {es.invalidity_source && (
                            <div style={{ display: 'flex', justifyContent: 'flex-end', marginBottom: '0.15rem' }}>
                                <span style={{ fontSize: 'var(--type-label)', color: 'var(--text-muted)', fontFamily: 'var(--font-mono)' }}>
                                    {es.invalidity_source}
                                </span>
                            </div>
                        )}

                        {/* Nearest Unmitigated FVGs or Order Blocks Below LTP */}
                        {showObs && obsBelow.length > 0 ? (
                            <div style={{ marginBottom: '0.25rem' }}>
                                <div style={{ fontSize: 'var(--type-label)', color: 'var(--text-muted)', letterSpacing: '0.04em', textTransform: 'uppercase', fontWeight: 500, marginBottom: '3px' }}>Order Blocks Below LTP</div>
                                {obsBelow.map((ob, i) => {
                                    const isBull = ob.type === 'ORDER_BLOCK_BULL'
                                    return (
                                        <div key={i} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '1px 0' }}>
                                            <span style={{ fontFamily: 'var(--font-mono)', fontSize: 'var(--type-label)', fontWeight: 500, color: isBull ? 'var(--signal-bullish)' : 'var(--signal-bearish)' }}>
                                                {ob.zone_bottom?.toFixed(0)}-{ob.zone_top?.toFixed(0)}
                                            </span>
                                            <div style={{ display: 'flex', alignItems: 'center', gap: '0.3rem' }}>
                                                <span style={{ fontSize: 'var(--type-label)', color: '#94A3B8' }}>{Math.abs(zoneMid(ob) - niftySpot).toFixed(0)}pts</span>
                                                <span style={{ fontSize: 'var(--type-label)', color: isBull ? 'var(--signal-bullish)' : 'var(--signal-bearish)' }}>{isBull ? 'OB+' : 'OB-'}</span>
                                            </div>
                                        </div>
                                    )
                                })}
                            </div>
                        ) : (
                            <div style={{ marginBottom: '0.25rem' }}>
                                <div style={{ fontSize: 'var(--type-label)', color: 'var(--text-muted)', letterSpacing: '0.04em', textTransform: 'uppercase', fontWeight: 500, marginBottom: '3px' }}>Nearest Unmitigated FVGs</div>
                                {fvgs.length > 0 ? fvgs.slice(0, 4).map((fvg, i) => (
                                    <div key={i} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '1px 0' }}>
                                        <span style={{ fontFamily: 'var(--font-mono)', fontSize: 'var(--type-label)', fontWeight: 500, color: fvg.is_primary ? 'var(--color-accent-blue)' : '#94A3B8' }}>
                                            {fvg.nifty_zone_bottom?.toFixed(0)}-{fvg.nifty_zone_top?.toFixed(0)}
                                            {fvg.is_primary && <span style={{ fontSize: 'var(--type-micro)', marginLeft: '2px' }}>●</span>}
                                        </span>
                                        <div style={{ display: 'flex', alignItems: 'center', gap: '0.3rem' }}>
                                            <span style={{ fontSize: 'var(--type-label)', color: '#94A3B8' }}>{fvg.spot_move_pts?.toFixed(0)}pts</span>
                                            <span style={{ fontSize: 'var(--type-label)', color: 'var(--text-muted)' }}>{fvg.gap_size?.toFixed(0)}gap</span>
                                            <span style={{ fontFamily: 'var(--font-mono)', fontSize: 'var(--type-label)', fontWeight: 500, color: fvg.is_primary ? 'var(--color-accent-blue)' : 'var(--text-muted)' }}>
                                                ₹{fvg.premium_target?.toFixed(1) ?? '--'}
                                            </span>
                                        </div>
                                    </div>
                                )) : (
                                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '1px 0' }}>
                                        <span style={{ fontFamily: 'var(--font-mono)', fontSize: 'var(--type-sm)', color: 'var(--text-muted)' }}>--</span>
                                        <span style={{ fontFamily: 'var(--font-mono)', fontSize: 'var(--type-sm)', color: 'var(--text-muted)' }}>--</span>
                                    </div>
                                )}
                            </div>
                        )}

                        {/* Premium Track — always visible */}
                        <div>
                            <div style={{ fontSize: 'var(--type-label)', color: 'var(--text-muted)', letterSpacing: '0.04em', textTransform: 'uppercase', fontWeight: 500, marginBottom: '3px' }}>Premium Track</div>
                            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '1px 0' }}>
                                <span style={{ fontSize: 'var(--type-label)', color: 'var(--text-muted)', letterSpacing: '0.04em', textTransform: 'uppercase', fontWeight: 500 }}>Optimal Convexity Entrance</span>
                                <span style={{ fontFamily: 'var(--font-mono)', fontSize: 'var(--type-body)', fontWeight: 600, color: isActiveSignal && es.entry_price > 0 ? '#E2E8F0' : 'var(--text-muted)' }}>
                                    {isActiveSignal && es.entry_price > 0 ? es.entry_price.toFixed(1) : '--'}
                                </span>
                            </div>
                            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '1px 0' }}>
                                <span style={{ fontSize: 'var(--type-label)', color: 'var(--text-muted)', letterSpacing: '0.04em', textTransform: 'uppercase', fontWeight: 500 }}>Last Traded Price</span>
                                <div style={{ display: 'flex', alignItems: 'center', gap: '0.3rem' }}>
                                    <span style={{ fontFamily: 'var(--font-mono)', fontSize: 'var(--type-body)', fontWeight: 600, color: !isActiveSignal ? 'var(--text-muted)' : es.current_pnl_pct > 0 ? 'var(--signal-bullish)' : es.current_pnl_pct < 0 ? 'var(--signal-bearish)' : 'var(--text-muted)' }}>
                                        {currentPremium > 0 ? currentPremium.toFixed(1) : '--'}
                                    </span>
                                    <span style={{ fontSize: 'var(--type-label)', color: !isActiveSignal ? 'var(--text-muted)' : es.current_pnl_pct > 0 ? 'var(--signal-bullish)' : es.current_pnl_pct < 0 ? 'var(--signal-bearish)' : 'var(--text-muted)' }}>
                                        {isActiveSignal && es.current_pnl_pct != null ? `${es.current_pnl_pct >= 0 ? '+' : ''}${es.current_pnl_pct.toFixed(1)}%` : '--'}
                                    </span>
                                </div>
                            {/* 3-Tier Targets */}
                            {targets.length > 0 ? (
                                <div style={{ marginTop: '4px' }}>
                                    <div style={{ fontSize: 'var(--type-micro)', color: 'var(--text-muted)', letterSpacing: '0.04em', textTransform: 'uppercase', fontWeight: 500, marginBottom: '2px' }}>
                                        Target Tiers{allTargetsAchieved ? ' ✓ All Achieved' : ''}
                                    </div>
                                    {allTargetsAchieved && (
                                        <div style={{ fontSize: 'var(--type-label)', color: 'var(--signal-bullish)', marginBottom: '2px', fontWeight: 500 }}>
                                            All targets achieved — thesis fully realized
                                        </div>
                                    )}
                                    {targets.map((t, i) => {
                                        const sourceColors = {
                                            SMC_FVG: 'var(--color-accent)', SMC_OB: 'var(--color-warning)', OI_WALL: 'var(--color-accent-blue)',
                                            GAMMA_FLIP: '#B794F4', LIQUIDITY_SWEEP: '#F687B3',
                                            DAILY_RANGE: '#68D391', ATR_EXT: '#94A3B8', WEAK_CONFLUENCE: '#718096',
                                        }
                                        const achieved = t.status === 'ACHIEVED'
                                        // t.reasoning[0] is the tier's own candidate — always present when
                                        // score > 0 (see _build_reasoning in trade_orchestrator.py); any
                                        // items after index 0 are confluence sources at the same level.
                                        const why = t.reasoning?.[0]?.why
                                        const confluence = (t.reasoning || []).slice(1)
                                        return (
                                            <div key={t.tier || i} style={{ padding: '1px 0', opacity: achieved ? 0.5 : 1 }}>
                                                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                                                    <div style={{ display: 'flex', alignItems: 'center', gap: '0.3rem' }}>
                                                        <span style={{ fontSize: 'var(--type-micro)', fontWeight: 600, color: '#94A3B8', fontFamily: 'var(--font-mono)' }}>{t.tier}</span>
                                                        <span style={{ fontSize: 'var(--type-micro)', color: sourceColors[t.source] || 'var(--text-muted)', padding: '0 4px', borderRadius: '2px', background: 'rgba(255,255,255,0.04)' }}>{t.source}</span>
                                                        {achieved && <span style={{ fontSize: 'var(--type-micro)', color: 'var(--signal-bullish)' }}>✓</span>}
                                                    </div>
                                                    <div style={{ display: 'flex', alignItems: 'center', gap: '0.3rem' }}>
                                                        <span style={{ fontFamily: 'var(--font-mono)', fontSize: 'var(--type-sm)', fontWeight: 600, color: achieved ? 'var(--text-muted)' : '#E2E8F0' }}>
                                                            {(t.price ?? 0).toFixed(1)}
                                                        </span>
                                                        <span style={{ fontSize: 'var(--type-label)', color: achieved ? 'var(--text-muted)' : 'var(--signal-bullish)' }}>
                                                            +{t.gain_pct}%
                                                        </span>
                                                        {t.index_level > 0 && (
                                                            <span style={{ fontSize: 'var(--type-micro)', color: 'var(--text-muted)', fontFamily: 'var(--font-mono)' }}>
                                                                @{(t.index_level ?? 0).toFixed(0)}
                                                            </span>
                                                        )}
                                                    </div>
                                                </div>
                                                {why && (
                                                    <div style={{ display: 'flex', justifyContent: 'flex-end', paddingRight: '0.1rem' }}>
                                                        <span style={{ fontSize: 'var(--type-label)', color: 'var(--text-muted)', fontStyle: 'italic' }}>
                                                            {why}{confluence.length > 0 ? ` +${confluence.length} confluence` : ''}
                                                        </span>
                                                    </div>
                                                )}
                                            </div>
                                        )
                                    })}
                                </div>
                            ) : (
                                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '1px 0' }}>
                                    <span style={{ fontSize: 'var(--type-label)', color: 'var(--text-muted)', letterSpacing: '0.04em', textTransform: 'uppercase', fontWeight: 500 }}>Target</span>
                                    <div style={{ display: 'flex', alignItems: 'center', gap: '0.3rem' }}>
                                        <span style={{ fontFamily: 'var(--font-mono)', fontSize: 'var(--type-body)', fontWeight: 600, color: es.target_price > 0 ? 'var(--color-accent-blue)' : 'var(--text-muted)' }}>
                                            {es.target_price > 0 ? es.target_price.toFixed(1) : '--'}
                                        </span>
                                        <span style={{ fontSize: 'var(--type-label)', color: 'var(--text-muted)' }}>{es.target_source || ''}</span>
                                    </div>
                                </div>
                            )}
                            </div>
                        </div>
                    </>
                )}
            </div>
        </div>
    )
}
