import React from 'react'
const { useState, useEffect } = React
import useMarketStore from '../../stores/marketStore'
import useSignalStore from '../../stores/signalStore'
import { fetchOiMicrostructure } from '../../services'
import { pollWhileVisible } from '../../utils/pollWhileVisible'

const ZoneCard = ({ zone, rank, spot }) => {
  const isBull = zone.type?.includes('BULLISH')
  const dirColor = isBull ? 'var(--signal-bullish)' : 'var(--signal-bearish)'
  const dirArrow = isBull ? '↑' : '↓'
  const edgeDist = zone.dist != null ? zone.dist : 9999
  const side = zone.bottom > spot ? 'above' : 'below'
  const dir = side === 'above' ? 'above' : 'below'
  return (
    <div style={{
      display: 'flex', flexDirection: 'column',
      padding: '4px 6px', marginBottom: '3px',
      borderRadius: '3px', background: 'rgba(255,255,255,0.02)',
      borderLeft: '2px solid ' + dirColor
    }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: '4px' }}>
        <span style={{ fontSize: 'var(--type-label)', color: '#94A3B8', fontWeight: 600, minWidth: '18px' }}>#{rank}</span>
        <span style={{
          fontSize: 'var(--type-micro)', fontWeight: 600, color: dirColor,
          background: isBull ? 'rgba(92,214,138,0.10)' : 'rgba(232,145,145,0.10)',
          padding: '1px 4px', borderRadius: '2px'
        }}>{zone.src} {zone.zone_type}</span>
        {zone.confluence > 0 && (
          <span style={{ fontSize: 'var(--type-micro)', color: 'var(--color-warning)', fontWeight: 500, marginLeft: 'auto' }}>{zone.confluence}x</span>
        )}
      </div>
      <div style={{ display: 'flex', alignItems: 'center', gap: '4px', marginTop: '2px' }}>
        <span style={{ fontFamily: 'var(--font-mono)', fontSize: 'var(--type-sm)', fontWeight: 600, color: '#E2E8F0' }}>
          {zone.bottom?.toFixed(0)}-{zone.top?.toFixed(0)}
        </span>
        <span style={{ fontSize: 'var(--type-micro)', color: '#94A3B8', fontWeight: 400 }}>
          {dirArrow} {dir} · {edgeDist.toFixed(0)}pt
        </span>
      </div>
    </div>
  )
}

const fmtZone = (l) => {
    if (l?.zone_top != null && l?.zone_bottom != null) return `${l.zone_bottom.toFixed(0)}-${l.zone_top.toFixed(0)}`
    if (l?.top != null && l?.bottom != null) return `${l.bottom.toFixed(0)}-${l.top.toFixed(0)}`
    if (l?.level) return l.level.toFixed(0)
    return null
}

const zoneMid = (l) => l?.zone_top != null && l?.zone_bottom != null
    ? (l.zone_top + l.zone_bottom) / 2
    : l?.top != null && l?.bottom != null
    ? (l.top + l.bottom) / 2
    : l?.zone_top ?? l?.zone_bottom ?? l?.top ?? l?.bottom ?? l?.level ?? null

const sortByDist = (arr, spot) =>
    [...arr].filter(l => zoneMid(l) != null).sort((a, b) => Math.abs(zoneMid(a) - spot) - Math.abs(zoneMid(b) - spot))

const Row = ({ label, value, valueColor, secondary }) => (
    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '3px 0' }}>
        <span style={{ fontSize: 'var(--type-label)', color: 'var(--text-muted)', letterSpacing: '0.04em', textTransform: 'uppercase', fontWeight: 500 }}>{label}</span>
        <div style={{ display: 'flex', alignItems: 'center', gap: '0.35rem' }}>
            <span style={{ fontFamily: 'var(--font-mono)', fontSize: 'var(--type-body)', fontWeight: 600, color: valueColor || '#E2E8F0' }}>{value}</span>
            {secondary && <span style={{ fontSize: 'var(--type-label)', color: '#94A3B8', fontWeight: 400 }}>{secondary}</span>}
        </div>
    </div>
)

export default function StructuralIntelligencePanel({ status: _status, signals: _signals }) {
    const storeStatus = useMarketStore()
    const storeSignals = useSignalStore()
    const status = _status?.nifty !== undefined ? _status : storeStatus
    const signals = _signals?.latest ? _signals : storeSignals

    const smc = signals?.latest?.index_smc || signals?.index_smc || {}
    const keyLevels = status?.key_levels || {}
    const levels = keyLevels.levels || []
    const q = keyLevels.intelligence || {}
    const spot = status?.nifty || 0
    const oiMicro = status?.oi_microstructure || {}
    const [detailData, setDetailData] = useState(null)

    const nearestZones = smc.nearest_zones || {}
    const zonesAbove = nearestZones.above || []
    const zonesBelow = nearestZones.below || []
    const allZones = [...zonesAbove, ...zonesBelow].filter(z => z.score > 0).sort((a, b) => (b.score || 0) - (a.score || 0)).slice(0, 3)

    useEffect(() => {
        let active = true
        const fetchDetail = async () => {
            try {
                const data = await fetchOiMicrostructure()
                if (active && data && data.call_walls) setDetailData(data)
            } catch (e) { console.warn("OI microstructure fetch failed:", e) }
        }
        fetchDetail()
        const stopPolling = pollWhileVisible(fetchDetail, 5000)
        return () => { active = false; stopPolling() }
    }, [])

    const structure = smc.market_structure || q.structure || '---'
    const swingHigh = smc.last_swing_high || q.swing_high || 0
    const swingLow = smc.last_swing_low || q.swing_low || 0
    const bosBull = smc.recent_bos_bullish || q.bos_bullish || false
    const bosBear = smc.recent_bos_bearish || q.bos_bearish || false
    const mssBull = smc.recent_mss_bullish || q.mss_bullish || false
    const mssBear = smc.recent_mss_bearish || q.mss_bearish || false

    const structureColor = structure === 'BULLISH' ? 'var(--signal-bullish)' : structure === 'BEARISH' ? 'var(--signal-bearish)' : '#94A3B8'

    const oiSupport = levels.filter(l => l.type === 'OI_WALL_SUPPORT')
    const oiResist = levels.filter(l => l.type === 'OI_WALL_RESISTANCE')

    const nearestCallWall = detailData?.call_walls?.length > 0
        ? detailData.call_walls.sort((a, b) => a.distance_from_spot - b.distance_from_spot)[0] : null
    const nearestPutWall = detailData?.put_walls?.length > 0
        ? detailData.put_walls.sort((a, b) => a.distance_from_spot - b.distance_from_spot)[0] : null

    const ps = oiMicro.positioning_state || {}
    const hasPs = ps.call_pressure || ps.put_support || ps.oi_migration || ps.concentration
    const callColor = ps.call_pressure === 'HEAVY' ? 'var(--signal-bearish)' : ps.call_pressure === 'NORMAL' ? 'var(--color-accent-blue)' : '#94A3B8'
    const putColor = ps.put_support === 'STRONG' ? 'var(--signal-bullish)' : ps.put_support === 'NORMAL' ? 'var(--color-accent-blue)' : '#94A3B8'
    const migColor = ps.oi_migration === 'UPWARD' ? 'var(--signal-bullish)' : ps.oi_migration === 'DOWNWARD' ? 'var(--signal-bearish)' : '#94A3B8'
    const arrow = ps.oi_migration === 'UPWARD' ? '\u2191' : ps.oi_migration === 'DOWNWARD' ? '\u2193' : '\u2194'
    const concColor = ps.concentration === 'HIGH' ? 'var(--color-warning)' : ps.concentration === 'MEDIUM' ? 'var(--color-accent-blue)' : '#94A3B8'

    const buildup = oiMicro.buildup_interpretation && oiMicro.buildup_interpretation !== 'INITIALIZING'
        ? oiMicro.buildup_interpretation : null

    const lp = oiMicro.liquidity_pockets && oiMicro.liquidity_pockets.length > 0 ? oiMicro.liquidity_pockets : null

    return (
        <div className="institutional-surface" style={{ padding: '0.6rem', height: '100%', display: 'flex', flexDirection: 'column' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.25rem' }}>
                <span style={{ fontSize: 'var(--type-label)', color: 'var(--text-muted)', letterSpacing: '0.06em', textTransform: 'uppercase', fontWeight: 500 }}>Structural Intelligence</span>
                <span style={{ fontFamily: 'var(--font-mono)', fontSize: 'var(--type-label)', fontWeight: 600, color: structureColor }}>{structure}</span>
            </div>

            <Row label="Swing High" value={swingHigh > 0 ? swingHigh.toFixed(0) : '--'} valueColor="var(--signal-bearish)" secondary={spot > 0 && swingHigh > 0 ? `${(spot - swingHigh).toFixed(0)}pts` : undefined} />
            <Row label="Swing Low" value={swingLow > 0 ? swingLow.toFixed(0) : '--'} valueColor="var(--signal-bullish)" secondary={spot > 0 && swingLow > 0 ? `${(spot - swingLow).toFixed(0)}pts` : undefined} />


            {/* ═══ Priority SMC Zones ═══ */}
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.2rem', marginTop: '0.15rem' }}>
                <span style={{ fontSize: 'var(--type-micro)', color: 'var(--text-muted)', letterSpacing: '0.04em', textTransform: 'uppercase', fontWeight: 600 }}>PRIORITY ZONES</span>
                {allZones.length > 3 && (
                    <span style={{ fontSize: 'var(--type-label)', color: 'var(--text-muted)', fontFamily: 'var(--font-mono)' }}>+{allZones.length - 3} more</span>
                )}
            </div>
            {allZones.length > 0 ? allZones.slice(0, 3).map((z, i) => (
                <ZoneCard key={`zone-${i}`} zone={z} rank={i + 1} spot={spot} />
            )) : (
                <div style={{ fontSize: 'var(--type-micro)', color: 'var(--text-muted)', textAlign: 'center', padding: '0.3rem 0' }}>No priority zones near price</div>
            )}

            {oiSupport.length > 0 ? (() => { const m = sortByDist(oiSupport, spot)[0]; const v = zoneMid(m); return v != null ? (
                <Row label="OI Support" value={v.toFixed(0)} valueColor="var(--signal-bullish)" secondary={`${Math.abs(v - spot).toFixed(0)}pts`} />
            ) : null })() : <Row label="OI Support" value="--" valueColor="var(--signal-bullish)" />}

            {oiResist.length > 0 ? (() => { const m = sortByDist(oiResist, spot)[0]; const v = zoneMid(m); return v != null ? (
                <Row label="OI Resist" value={v.toFixed(0)} valueColor="var(--signal-bearish)" secondary={`${Math.abs(v - spot).toFixed(0)}pts`} />
            ) : null })() : <Row label="OI Resist" value="--" valueColor="var(--signal-bearish)" />}

            <Row label="Call Wall" value={nearestCallWall ? `${nearestCallWall.strike}` : '--'} valueColor="var(--signal-bearish)" secondary={nearestCallWall ? `${nearestCallWall.oi.toLocaleString('en-IN')}L, ${Number(nearestCallWall.distance_from_spot).toFixed(0)}pts` : undefined} />
            <Row label="Put Wall" value={nearestPutWall ? `${nearestPutWall.strike}` : '--'} valueColor="var(--signal-bullish)" secondary={nearestPutWall ? `${nearestPutWall.oi.toLocaleString('en-IN')}L, ${Number(nearestPutWall.distance_from_spot).toFixed(0)}pts` : undefined} />

            <div style={{ height: '1px', background: 'rgba(255,255,255,0.06)', margin: '0.3rem 0' }} />
            <div style={{ fontSize: 'var(--type-label)', color: 'var(--text-muted)', letterSpacing: '0.06em', textTransform: 'uppercase', fontWeight: 500, marginBottom: '0.2rem' }}>
                OI Microstructure
            </div>

            <Row label="Call Pressure" value={hasPs ? ps.call_pressure : '--'} valueColor={callColor} />
            <Row label="Put Support" value={hasPs ? ps.put_support : '--'} valueColor={putColor} />
            <Row label="OI Migration" value={hasPs ? `${arrow} ${ps.oi_migration}` : '--'} valueColor={migColor} secondary={hasPs && oiMicro.migration_velocity ? `v=${oiMicro.migration_velocity}` : undefined} />
            <Row label="Concentration" value={hasPs ? `${oiMicro.concentration_pct || 0}%` : '--'} valueColor={concColor} secondary={hasPs ? ps.concentration : undefined} />
            <Row label="Build-Up" value={buildup || '--'} valueColor="#E2E8F0" />

            {lp && (
                <Row
                    label="Liquidity Pockets"
                    value={lp.map(v => v.toLocaleString('en-IN')).join(', ')}
                    valueColor="var(--color-warning)"
                    secondary="thin liquidity, high slippage risk"
                />
            )}


        </div>
    )
}
