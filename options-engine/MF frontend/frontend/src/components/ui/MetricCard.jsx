function TrendUp() {
  return (
    <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
      <polyline points="23 6 13.5 15.5 8.5 10.5 1 18" /><polyline points="17 6 23 6 23 12" />
    </svg>
  )
}
function TrendDown() {
  return (
    <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
      <polyline points="23 18 13.5 8.5 8.5 13.5 1 6" /><polyline points="17 18 23 18 23 12" />
    </svg>
  )
}
function Minus() {
  return (
    <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
      <line x1="5" y1="12" x2="19" y2="12" />
    </svg>
  )
}

const COLORS = {
  default: { accent: 'text-[#94A3B8]', border: 'border-[rgba(255,255,255,0.08)]' },
  green: { accent: 'text-[#5CD68A]', border: 'border-[rgba(92,214,138,0.2)]' },
  red: { accent: 'text-[#E89191]', border: 'border-[rgba(232,145,145,0.2)]' },
  blue: { accent: 'text-[#7BA8D0]', border: 'border-[rgba(74,127,179,0.2)]' },
  purple: { accent: 'text-[#8FA6C4]', border: 'border-[rgba(143,166,196,0.2)]' },
  amber: { accent: 'text-[#C9B473]', border: 'border-[rgba(201,180,115,0.2)]' },
}

export function MetricCard({ label, value, change, changeLabel, prefix, suffix, className = '', color = 'default', index = 0 }) {
  const c = COLORS[color] || COLORS.default
  const isPositive = change !== undefined && change >= 0
  const isNegative = change !== undefined && change < 0

  return (
    <div
      className={`animate-fade-in group rounded-lg border ${c.border} bg-transparent p-4 transition-transform duration-200 ease-out hover:-translate-y-0.5 ${className}`}
      style={{ animationDelay: `${index * 30}ms` }}
    >
      <div className="text-[11px] font-medium text-[#8A9CB5] uppercase tracking-wider mb-1.5">{label}</div>
      <div className="flex items-baseline gap-1.5">
        {prefix && <span className="text-sm text-[#94A3B8]">{prefix}</span>}
        <span className="font-mono text-2xl font-bold text-[#E5E7EB] tabular-nums tracking-tight">{value}</span>
        {suffix && <span className="text-xs text-[#94A3B8]">{suffix}</span>}
      </div>
      {(change !== undefined || changeLabel) && (
        <div className="flex items-center gap-1 mt-1.5">
          {change !== undefined && (
            <span className={isPositive ? 'text-[#5CD68A]' : isNegative ? 'text-[#E89191]' : 'text-[#94A3B8]'}>
              {isPositive ? <TrendUp /> : isNegative ? <TrendDown /> : <Minus />}
            </span>
          )}
          <span className={`text-xs font-medium ${isPositive ? 'text-[#5CD68A]' : isNegative ? 'text-[#E89191]' : 'text-[#94A3B8]'}`}>
            {change !== undefined && `${isPositive ? '+' : ''}${change}%`}
            {changeLabel && (change !== undefined ? ` ${changeLabel}` : changeLabel)}
          </span>
        </div>
      )}
    </div>
  )
}

export default MetricCard
