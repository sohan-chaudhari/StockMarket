const TREND = {
  up: { text: 'text-[#5CD68A]', glow: 'rgba(92,214,138,0.2)' },
  down: { text: 'text-[#E89191]', glow: 'rgba(232,145,145,0.2)' },
  neutral: { text: 'text-[#C9B473]', glow: 'rgba(201,180,115,0.2)' },
}

export default function KpiCard({ label, value, change, icon, trend, color, glowColor }) {
  const t = trend ? TREND[trend] : null
  const glow = glowColor || (t ? t.glow : 'rgba(74,127,179,0.2)')

  let changeText = null
  if (change !== undefined && change !== null) {
    if (typeof change === 'string') changeText = change
    else changeText = `${change > 0 ? '+' : ''}${Number(change).toFixed(2)}%`
  }

  return (
    <div className="glassy rounded-xl p-5 glow-accent" style={{ '--glow-color': glow }}>
      <div className="flex items-start justify-between mb-3">
        <span className="text-xs font-medium text-[#94A3B8] uppercase tracking-wider">{label}</span>
        {icon && (
          <div
            className="w-9 h-9 rounded-lg flex items-center justify-center"
            style={{ backgroundColor: color ? `${color}20` : 'rgba(74,127,179,0.1)', color: color || '#7BA8D0' }}
          >
            {icon}
          </div>
        )}
      </div>
      <div className="text-2xl font-bold text-[#E5E7EB] tracking-tight font-mono tabular-nums">
        {typeof value === 'number' ? (Number.isInteger(value) ? value : value.toFixed(2)) : value}
      </div>
      {changeText && (
        <div className="flex items-center gap-1.5 mt-1.5">
          <span className={`text-xs font-medium ${t ? t.text : 'text-[#94A3B8]'}`}>{changeText}</span>
          <span className="text-xs text-[#8A9CB5]">vs last period</span>
        </div>
      )}
    </div>
  )
}
