/**
 * Dashboard KPI strip — larger, quieter numbers than the old metric grid.
 * Items are dropped (never zero-filled) when the underlying value is unknown.
 */
export default function KpiStrip({ items = [] }) {
  const visible = items.filter(Boolean)
  if (visible.length === 0) return null

  return (
    <div className="mb-6 grid grid-cols-2 gap-4 md:grid-cols-3 lg:grid-cols-5">
      {visible.map((k, i) => (
        <div
          key={k.label}
          className="animate-fade-in glassy rounded-xl p-4"
          style={{ animationDelay: `${i * 40}ms` }}
        >
          <div className="mb-2 text-[11px] font-medium uppercase tracking-wider text-[#8A9CB5]">{k.label}</div>
          <div className="flex items-baseline gap-1">
            {k.prefix ? <span className="text-sm text-[#94A3B8]">{k.prefix}</span> : null}
            <span className="font-mono text-[1.6rem] font-bold leading-none tracking-tight text-[#E5E7EB] tabular-nums">
              {k.value}
            </span>
            {k.suffix ? <span className="text-sm text-[#94A3B8]">{k.suffix}</span> : null}
          </div>
          {k.caption ? (
            <div className="mt-2 truncate text-[11px] font-medium" style={{ color: k.color || '#94A3B8' }}>
              {k.caption}
            </div>
          ) : null}
        </div>
      ))}
    </div>
  )
}
