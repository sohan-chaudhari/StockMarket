import { useMemo, useState } from 'react'
import { theme } from '../../lib/theme'
import { toNum } from '../../lib/format'
import { VizEmpty, TipShell, TipRow, withAlpha } from './_shared'

/**
 * Nested portfolio treemap — category → fund, sized by portfolio weight.
 *
 * Weight is treated as relative, so both decimal (0.12) and percent (12) inputs
 * lay out identically. Binary slice-and-dice keeps the layout deterministic and
 * avoids pulling in a third-party treemap. Null / non-positive weights are
 * dropped; if nothing remains an honest empty state is shown.
 *
 * funds:       [{ scheme_id, scheme_name, sebi_category, weight }]
 * categoryKey/ labelKey/ weightKey let callers map other payload shapes.
 */

/** Recursive slice-and-dice layout on a 0–100 × 0–100 local grid. */
function layout(items, x, y, w, h) {
  if (items.length === 0) return []
  if (items.length === 1) return [{ ...items[0], x, y, w, h }]
  const total = items.reduce((s, i) => s + i.value, 0)
  if (total <= 0 || w <= 0 || h <= 0) {
    return items.map((i) => ({ ...i, x, y, w: 0, h: 0 }))
  }
  let acc = 0
  let split = items.length - 1
  for (let i = 0; i < items.length; i += 1) {
    acc += items[i].value
    if (acc >= total / 2) { split = i + 1; break }
  }
  const head = items.slice(0, split)
  const tail = items.slice(split)
  if (head.length === 0 || tail.length === 0) return [{ ...items[0], x, y, w, h }]
  const headFrac = head.reduce((s, i) => s + i.value, 0) / total
  if (w >= h) {
    const headW = w * headFrac
    return [...layout(head, x, y, headW, h), ...layout(tail, x + headW, y, w - headW, h)]
  }
  const headH = h * headFrac
  return [...layout(head, x, y, w, headH), ...layout(tail, x, y + headH, w, h - headH)]
}

function TreemapTooltip({ hover }) {
  if (!hover) return null
  return (
    <div className="pointer-events-none absolute right-2 top-2 z-10">
      <TipShell title={hover.name}>
        <TipRow label="Category" value={hover.category} />
        <TipRow label="Weight" value={hover.pct} color={hover.color} />
      </TipShell>
    </div>
  )
}

export default function PortfolioTreemap({
  funds,
  height = 340,
  categoryKey = 'sebi_category',
  labelKey = 'scheme_name',
  weightKey = 'weight',
}) {
  const [hover, setHover] = useState(null)

  const { categories, total } = useMemo(() => {
    const byCat = new Map()
    for (const f of funds || []) {
      const w = toNum(f?.[weightKey])
      if (w == null || w <= 0) continue
      const cat = f?.[categoryKey] || 'Other'
      const name = f?.[labelKey] || f?.scheme_name || f?.ticker || f?.scheme_id || 'Fund'
      const list = byCat.get(cat) ?? []
      list.push({ id: f?.scheme_id ?? f?.id ?? `${cat}-${list.length}`, name, value: w })
      byCat.set(cat, list)
    }
    const cats = [...byCat.entries()]
      .map(([name, children]) => ({
        name,
        value: children.reduce((s, c) => s + c.value, 0),
        children: [...children].sort((a, b) => b.value - a.value),
      }))
      .sort((a, b) => b.value - a.value)
    const t = cats.reduce((s, c) => s + c.value, 0)
    return { categories: cats, total: t }
  }, [funds, categoryKey, labelKey, weightKey])

  const catLayout = useMemo(
    () => (categories.length ? layout(categories, 0, 0, 100, 100) : []),
    [categories],
  )

  if (categories.length === 0 || total <= 0) {
    return (
      <VizEmpty
        title="No allocation to map"
        hint="Positive portfolio weights are required to build this treemap."
        height={height}
      />
    )
  }

  const pctOf = (value) => `${((value / total) * 100).toFixed(1)}%`

  const handleEnter = (child, category, color) => {
    setHover({
      name: child.name,
      category,
      pct: pctOf(child.value),
      color,
    })
  }

  return (
    <div className="w-full" role="img" aria-label="Portfolio allocation treemap: category to fund, area by portfolio weight">
      <div
        className="relative w-full overflow-hidden rounded-lg"
        style={{ height, background: 'rgba(255,255,255,0.01)' }}
        onMouseLeave={() => setHover(null)}
      >
        {catLayout.map((cat, ci) => {
          const color = theme.chartPalette[ci % theme.chartPalette.length]
          const childLayout = layout(cat.children, 0, 0, 100, 100)
          const showHeader = cat.h >= 9
          return (
            <div
              key={cat.name}
              className="absolute"
              style={{ left: `${cat.x}%`, top: `${cat.y}%`, width: `${cat.w}%`, height: `${cat.h}%`, padding: 2 }}
            >
              <div
                className="relative h-full w-full overflow-hidden rounded-md"
                style={{
                  background: withAlpha(color, 0.06),
                  border: `1px solid ${withAlpha(color, 0.4)}`,
                  boxSizing: 'border-box',
                }}
              >
                {showHeader ? (
                  <div
                    className="absolute inset-x-0 top-0 z-[1] truncate px-1.5 font-mono text-[9px] font-semibold uppercase tracking-wider"
                    style={{ height: 15, lineHeight: '15px', color, background: withAlpha(color, 0.1) }}
                    title={cat.name}
                  >
                    {cat.name} · {pctOf(cat.value)}
                  </div>
                ) : null}
                <div className="absolute inset-x-0 bottom-0" style={{ top: showHeader ? 15 : 0 }}>
                  {childLayout.map((child) => {
                    const wide = child.w >= 13 && child.h >= 9
                    return (
                      <div
                        key={child.id}
                        className="absolute"
                        style={{ left: `${child.x}%`, top: `${child.y}%`, width: `${child.w}%`, height: `${child.h}%` }}
                        onMouseEnter={() => handleEnter(child, cat.name, color)}
                      >
                        <div
                          className="h-full w-full overflow-hidden rounded-[3px]"
                          style={{
                            background: withAlpha(color, 0.16 + 0.3 * (child.value / cat.value)),
                            border: `1px solid ${theme.background.primary}`,
                            boxSizing: 'border-box',
                          }}
                          title={`${child.name} · ${pctOf(child.value)}`}
                        >
                          {wide ? (
                            <span className="block truncate px-1 pt-0.5 font-mono text-[9px]" style={{ color: theme.text.primary }}>
                              {child.name}
                            </span>
                          ) : null}
                          {wide && child.h >= 18 ? (
                            <span className="block truncate px-1 font-mono text-[9px] font-semibold" style={{ color: theme.text.secondary }}>
                              {pctOf(child.value)}
                            </span>
                          ) : null}
                        </div>
                      </div>
                    )
                  })}
                </div>
              </div>
            </div>
          )
        })}
        <TreemapTooltip hover={hover} />
      </div>

      <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 px-1">
        {categories.map((c, i) => (
          <span key={c.name} className="flex items-center gap-1.5 text-[9px]" style={{ color: theme.text.muted }}>
            <span
              className="h-2 w-3 rounded-sm"
              style={{ background: withAlpha(theme.chartPalette[i % theme.chartPalette.length], 0.5) }}
            />
            {c.name} · {pctOf(c.value)}
          </span>
        ))}
        <span className="text-[9px]" style={{ color: theme.text.muted }}>area = portfolio weight · category → fund</span>
      </div>
    </div>
  )
}
