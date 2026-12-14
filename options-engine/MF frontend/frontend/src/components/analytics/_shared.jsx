import { theme } from '../../lib/theme'

export function MetricBar({ value, max = 100, color, height = 4, track = 'rgba(255,255,255,0.06)' }) {
  const pct = Math.min(100, Math.max(0, ((value ?? 0) / max) * 100))
  return (
    <div style={{ height, borderRadius: height / 2, background: track, overflow: 'hidden' }}>
      <div
        style={{
          height: '100%',
          width: `${pct}%`,
          background: color || theme.accent.light,
          transition: 'width 0.4s ease',
        }}
      />
    </div>
  )
}

export function StatTile({ label, value, color, sub }) {
  return (
    <div className="rounded-lg border border-[rgba(255,255,255,0.06)] bg-[rgba(255,255,255,0.02)] px-3 py-3 text-center">
      <div
        className="font-mono text-base font-semibold tabular-nums"
        style={{ color: color || theme.text.primary }}
      >
        {value ?? '—'}
      </div>
      <div className="mt-0.5 text-[10px] uppercase tracking-wider text-[#8A9CB5]">{label}</div>
      {sub && <div className="mt-0.5 text-[10px] text-[#8A9CB5]">{sub}</div>}
    </div>
  )
}

export function SectionTitle({ children, right }) {
  return (
    <div className="mb-3 flex items-center justify-between gap-3">
      <h4 className="text-xs font-semibold uppercase tracking-wider text-[#E5E7EB]">{children}</h4>
      {right}
    </div>
  )
}

export function TabError({ children }) {
  return (
    <div
      className="rounded-lg border px-4 py-3 text-xs"
      style={{ borderColor: theme.negative.border, background: theme.negative.bgSoft, color: theme.negative.base }}
    >
      {children}
    </div>
  )
}

export function BarRow({ label, value, max = 100, color, sub, format }) {
  return (
    <div className="mb-2">
      <div className="mb-1 flex items-baseline justify-between gap-2 text-xs">
        <span className="text-[#94A3B8]">{label}</span>
        <span className="font-mono tabular-nums" style={{ color: color || theme.text.primary }}>
          {format ? format(value) : value ?? '—'}
        </span>
      </div>
      <MetricBar value={value} max={max} color={color} />
      {sub && <div className="mt-0.5 text-[10px] text-[#8A9CB5]">{sub}</div>}
    </div>
  )
}
