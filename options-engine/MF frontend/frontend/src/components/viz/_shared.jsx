import { theme } from '../../lib/theme'

/** Honest empty placeholder — never fabricates a chart from missing data. */
export function VizEmpty({ title = 'No data', hint, height = 200 }) {
  return (
    <div
      className="flex flex-col items-center justify-center rounded-lg border border-dashed text-center"
      style={{ height, borderColor: theme.border.whiteLow, background: 'rgba(255,255,255,0.01)' }}
    >
      <p className="text-xs font-medium" style={{ color: theme.text.secondary }}>{title}</p>
      {hint ? (
        <p className="mt-1 max-w-[280px] px-4 text-[10px]" style={{ color: theme.text.muted }}>{hint}</p>
      ) : null}
    </div>
  )
}

/** Glass tooltip shell matching the QuantScope tooltip language. */
export function TipShell({ title, children }) {
  return (
    <div className="rounded-lg border border-[rgba(255,255,255,0.08)] bg-[rgba(10,10,10,0.96)] px-3 py-2 text-xs shadow-lg">
      {title != null ? <p className="mb-1 font-medium" style={{ color: theme.text.primary }}>{title}</p> : null}
      {children}
    </div>
  )
}

export function TipRow({ label, value, color }) {
  return (
    <div className="flex items-center justify-between gap-4 py-0.5">
      <span className="text-[11px]" style={{ color: theme.text.secondary }}>{label}</span>
      <span className="font-mono text-[11px] font-medium tabular-nums" style={{ color: color || theme.text.primary }}>{value}</span>
    </div>
  )
}

/** Shared recharts axis tick style. */
export const axisTick = { fontSize: 10, fill: theme.text.muted, fontFamily: theme.font.mono }

/** Stable colour per category, drawn from the central chart palette. */
export function tierColor(tier, tiers) {
  const idx = tiers.indexOf(tier)
  if (idx < 0) return theme.text.muted
  return theme.chartPalette[idx % theme.chartPalette.length]
}

/** Alpha-blend a hex colour; passes through non-hex inputs unchanged. */
export function withAlpha(color, alpha) {
  if (typeof color !== 'string' || !color.startsWith('#')) return color
  const h = color.slice(1)
  const full = h.length === 3 ? h.split('').map((c) => c + c).join('') : h
  const n = parseInt(full, 16)
  if (!Number.isFinite(n)) return color
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${alpha})`
}
