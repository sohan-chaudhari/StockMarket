import React, { useMemo } from 'react'

const MAX_CELLS = 24

// Horizontal intensity strip: one cell per strike, hue = sign (teal positive,
// orange negative), opacity = |value| relative to the window max. Reads
// sign+magnitude across the chain in one glance — used for Vanna/Charm where
// the flip pattern across strikes is the signal, not exact magnitudes.
// onHoverStrike/activeStrike: optional linked-selection hooks — hovering a
// cell here can drive a matching ReferenceLine on a StrikeProfileChart
// rendered alongside it (see VannaExposureSection/CharmExposureSection,
// the two pages that render both components together). Omitting these
// props is a no-op, so every other consumer of this component is unaffected.
export default function StrikeHeatmap({ data, height = 46, activeStrike, onHoverStrike }) {
  const cells = useMemo(() => {
    const sorted = [...(data || [])].filter(d => d.strike > 0).sort((a, b) => a.strike - b.strike)
    if (sorted.length <= MAX_CELLS) return sorted
    // Window on the peak-|value| region (ATM in practice for vanna/charm) —
    // the payload carries no spot, so the exposure peak is the anchor.
    let peakIdx = 0
    for (let i = 1; i < sorted.length; i++) {
      if (Math.abs(sorted[i].value) > Math.abs(sorted[peakIdx].value)) peakIdx = i
    }
    const half = Math.floor(MAX_CELLS / 2)
    const start = Math.max(0, Math.min(peakIdx - half, sorted.length - MAX_CELLS))
    return sorted.slice(start, start + MAX_CELLS)
  }, [data])

  if (cells.length === 0) return null
  const maxAbs = Math.max(...cells.map(c => Math.abs(c.value)), 1e-9)

  return (
    <div>
      <div style={{ display: 'flex', gap: '2px', height }} onMouseLeave={() => onHoverStrike && onHoverStrike(null)}>
        {cells.map(c => {
          const t = Math.abs(c.value) / maxAbs
          const bg = c.value >= 0
            ? `rgba(79, 209, 197, ${0.10 + 0.80 * t})`
            : `rgba(221, 107, 32, ${0.10 + 0.80 * t})`
          const isActive = activeStrike === c.strike
          return (
            <div
              key={c.strike}
              title={`${c.strike}: ${Number(c.value).toLocaleString('en-IN', { maximumFractionDigits: 0 })}`}
              onMouseEnter={() => onHoverStrike && onHoverStrike(c.strike)}
              style={{
                flex: 1, background: bg, borderRadius: '3px',
                outline: isActive ? '2px solid #E2E8F0' : 'none',
                cursor: onHoverStrike ? 'pointer' : 'default',
              }}
            />
          )
        })}
      </div>
      <div style={{ display: 'flex', gap: '2px', marginTop: '3px' }}>
        {cells.map((c, i) => (
          <div key={c.strike} style={{ flex: 1, textAlign: 'center', fontSize: 'var(--type-micro)', fontFamily: 'var(--font-mono)', color: 'var(--text-muted)' }}>
            {i % 4 === 0 ? c.strike : ''}
          </div>
        ))}
      </div>
    </div>
  )
}
