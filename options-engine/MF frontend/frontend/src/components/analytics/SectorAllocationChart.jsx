import { useMemo } from 'react'
import { Panel, Badge, EmptyState } from '../ui'

/**
 * Real portfolio-level sector allocation (`holdings.sector_allocation.sector_weights`)
 * rendered as a TREEMAP — each sector's tile area is proportional to its weight.
 * A deep, high-contrast palette (light labels on saturated fills) keeps it premium
 * and readable against the dark surface. Honest source disclosure retained.
 */

// Deep, saturated, evenly-spaced hues — distinct neighbours, white text on top.
const SECTOR_PALETTE = [
  '#0F4C5C', '#1B6CA8', '#2A4E9E', '#5A3E9E', '#8A3E8C', '#A64A3A',
  '#B0742B', '#7A8C2A', '#2A8C5E', '#2A7A8C', '#3E5A8C', '#6A3E7A',
]

function treemap(items, x, y, w, h, horizontal, out) {
  if (!items.length) return
  if (items.length === 1) {
    out.push({ ...items[0], x, y, w, h })
    return
  }
  const total = items.reduce((s, i) => s + i.value, 0) || 1
  const frac = items[0].value / total
  if (horizontal) {
    const w0 = w * frac
    out.push({ ...items[0], x, y, w: w0, h })
    treemap(items.slice(1), x + w0, y, w - w0, h, !horizontal, out)
  } else {
    const h0 = h * frac
    out.push({ ...items[0], x, y, w, h: h0 })
    treemap(items.slice(1), x, y + h0, w, h - h0, !horizontal, out)
  }
}

export default function SectorAllocationChart({ allocation, asOf }) {
  const data = useMemo(() => Object.entries(allocation?.sector_weights || {})
    .map(([name, value]) => ({ name, value: Number(value) || 0 }))
    .filter((d) => d.value > 0)
    .sort((a, b) => b.value - a.value), [allocation])

  const W = 1000
  const H = 560
  const tiles = useMemo(() => {
    const out = []
    treemap(data, 0, 0, W, H, W >= H, out)
    return out
  }, [data])

  const source = allocation?.source
  const asOfDate = asOf || allocation?.as_of_date

  return (
    <Panel
      title="Sector Allocation"
      subtitle={asOfDate ? `As of ${asOfDate}` : undefined}
      action={
        <div className="flex items-center gap-1.5">
          {allocation?.top_sector && <Badge variant="blue">{allocation.top_sector}</Badge>}
          {source && <Badge variant="default" size="sm">{source}</Badge>}
        </div>
      }
    >
      {data.length === 0 ? (
        <EmptyState
          title="No sector allocation available"
          reason="The holdings source for this fund carries no portfolio-level sector weights."
          hint="Try again after the next holdings refresh."
        />
      ) : (
        <>
          <svg viewBox={`0 0 ${W} ${H}`} className="w-full" role="img" aria-label="Sector allocation treemap by portfolio weight">
            {tiles.map((t, i) => {
              const color = SECTOR_PALETTE[i % SECTOR_PALETTE.length]
              const big = t.w > 150 && t.h > 60
              const mid = t.w > 110 && t.h > 36
              return (
                <g key={t.name}>
                  <rect x={t.x + 2} y={t.y + 2} width={Math.max(0, t.w - 4)} height={Math.max(0, t.h - 4)} rx="6" fill={color} stroke="rgba(10,10,10,0.65)" strokeWidth="1">
                    <title>{`${t.name} · ${t.value.toFixed(2)}%`}</title>
                  </rect>
                  {mid && (
                    <text x={t.x + 12} y={t.y + (big ? 26 : 20)} fontSize={big ? 15 : 12} fontWeight="600" fill="#FFFFFF" fontFamily="var(--font-body)">
                      {t.name.length > (big ? 26 : 18) ? `${t.name.slice(0, big ? 24 : 16)}…` : t.name}
                    </text>
                  )}
                  {mid && (
                    <text x={t.x + 12} y={t.y + (big ? 46 : 36)} fontSize={big ? 13 : 11} fill="rgba(255,255,255,0.72)" fontFamily="var(--font-mono)">
                      {t.value.toFixed(2)}%
                    </text>
                  )}
                </g>
              )
            })}
          </svg>

          <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1 border-t border-[rgba(255,255,255,0.04)] pt-3 text-[0.75rem] text-[#8A9CB5]">
            {allocation?.n_sectors != null && <span>{allocation.n_sectors} sectors</span>}
            {allocation?.top_sector_weight != null && (
              <span>Top: <span className="font-mono text-[#94A3B8]">{Number(allocation.top_sector_weight).toFixed(2)}%</span></span>
            )}
            {allocation?.sector_hhi != null && (
              <span>HHI: <span className="font-mono text-[#94A3B8]">{Number(allocation.sector_hhi).toFixed(3)}</span></span>
            )}
          </div>
        </>
      )}
    </Panel>
  )
}
