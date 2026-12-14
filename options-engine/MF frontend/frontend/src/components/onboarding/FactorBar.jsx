import { theme } from '../../lib/theme'

function barColor(value) {
  if (value >= 70) return theme.positive.base
  if (value >= 45) return theme.accent.light
  return theme.warning.base
}

export default function FactorBar({ label, value, hint }) {
  const color = barColor(value)
  return (
    <div>
      <div className="flex items-baseline justify-between gap-2">
        <span className="text-[0.85rem] text-[#E5E7EB]">{label}</span>
        <span className="font-mono text-[0.85rem] font-semibold tabular-nums" style={{ color }}>{value}</span>
      </div>
      <div className="mt-1.5 h-1.5 overflow-hidden rounded bg-[rgba(255,255,255,0.06)]">
        <div className="h-full rounded transition-all" style={{ width: `${value}%`, background: color }} />
      </div>
      <div className="mt-1 text-[11px] text-[#8A9CB5]">{hint}</div>
    </div>
  )
}
