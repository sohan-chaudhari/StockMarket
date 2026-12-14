import React, { useMemo } from 'react'

// Compact horizontal "where are we relative to the key levels" visual — the
// canonical SpotGamma-style zone map. Distinct from StrikeProfileChart
// (which shows the full exposure-by-strike bar chart): this is a single-row
// ruler answering "is spot near support, resistance, pin, or a gamma flip"
// at a glance, without scanning a chart's x-axis.
//
// zones: [{label, value, color, side}] — side is 'above'|'below' to stack
// the label above or below the ruler line so nearby zones don't collide.
//
// 2026-11-02 fixes:
//  * the tick used `height: -14`, which is invalid CSS — every "above" zone
//    (Call Wall, Max Pain) rendered a zero-height tick and was effectively
//    invisible. Ticks are now drawn with explicit top/bottom offsets.
//  * label text is coloured with the caller's `color`; callers now pass the
//    *-text tokens (light teal / light orange) instead of the dark instrument
//    colours, so the Put Wall label is readable on the dark panel.
//  * each zone gets a 2px stem plus a dot, and the value uses the normal
//    text colour, so a zone is legible even when its series colour is close
//    to the panel background.
export default function ZoneRuler({ spot, zones = [], height = 96 }) {
  const valid = zones.filter(z => z && z.value != null && !Number.isNaN(Number(z.value)))
  const points = useMemo(() => {
    if (spot == null || valid.length === 0) return null
    const values = [spot, ...valid.map(z => Number(z.value))]
    const lo = Math.min(...values)
    const hi = Math.max(...values)
    const pad = Math.max((hi - lo) * 0.12, 1)
    const min = lo - pad
    const max = hi + pad
    const pct = (v) => ((v - min) / (max - min)) * 100
    return { min, max, spotPct: pct(spot), zonePcts: valid.map(z => ({ ...z, pct: pct(Number(z.value)) })) }
  }, [spot, valid])

  if (!points) return null

  const STEM = 16

  return (
    <div style={{ padding: '0.5rem 0.75rem 0', position: 'relative', height }}>
      <div style={{ position: 'relative', height: 2, background: 'rgba(255,255,255,0.10)', marginTop: 38, borderRadius: 1 }}>
        {points.zonePcts.map((z) => {
          const above = z.side !== 'below'
          return (
            <div
              key={`${z.label}-${z.value}`}
              style={{ position: 'absolute', left: `${Math.min(98, Math.max(2, z.pct))}%`, top: 0, transform: 'translateX(-50%)' }}
              title={`${z.label}: ${Math.round(z.value).toLocaleString('en-IN')}`}
            >
              {/* tick: stems up for 'above', down for 'below' — explicit offsets, no negative height */}
              <div
                style={{
                  position: 'absolute',
                  left: 0,
                  width: 2,
                  height: STEM,
                  top: above ? -STEM : 0,
                  background: z.color,
                  opacity: 0.9,
                }}
              />
              <div
                style={{
                  position: 'absolute',
                  left: -2,
                  width: 6,
                  height: 6,
                  borderRadius: '50%',
                  top: -3,
                  background: z.color,
                  boxShadow: '0 0 0 1px rgba(0,0,0,0.55)',
                }}
              />
              <div
                style={{
                  position: 'absolute',
                  top: above ? -(STEM + 30) : STEM + 4,
                  left: '50%',
                  transform: 'translateX(-50%)',
                  whiteSpace: 'nowrap',
                  fontSize: 'var(--type-label)',
                  fontFamily: 'var(--font-mono)',
                  color: z.color,
                  display: 'flex',
                  flexDirection: 'column',
                  alignItems: 'center',
                  gap: '1px',
                  textShadow: '0 1px 2px rgba(0,0,0,0.8)',
                }}
              >
                <span style={{ fontWeight: 600 }}>{z.label}</span>
                <span style={{ color: 'var(--text-secondary)' }}>{Math.round(z.value).toLocaleString('en-IN')}</span>
              </div>
            </div>
          )
        })}
        {/* Spot marker rendered last so it draws on top of zone ticks */}
        <div style={{ position: 'absolute', left: `${Math.min(98, Math.max(2, points.spotPct))}%`, top: -7, transform: 'translateX(-50%)' }}>
          <div style={{
            width: 0, height: 0, borderLeft: '5px solid transparent', borderRight: '5px solid transparent',
            borderTop: '8px solid #E2E8F0', margin: '0 auto',
          }} />
          <div style={{
            marginTop: 2, fontSize: 'var(--type-micro)', fontFamily: 'var(--font-mono)', fontWeight: 700, color: '#E2E8F0',
            textAlign: 'center', whiteSpace: 'nowrap', textShadow: '0 1px 2px rgba(0,0,0,0.8)',
          }}>
            SPOT {Math.round(spot).toLocaleString('en-IN')}
          </div>
        </div>
      </div>
    </div>
  )
}
