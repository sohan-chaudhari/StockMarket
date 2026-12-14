const COLOR_MAP = {
  brand:  { track: 'rgba(79,209,197,0.12)',  fill: 'var(--color-accent)' },
  green:  { track: 'rgba(63,185,80,0.12)',   fill: 'var(--signal-bullish)' },
  yellow: { track: 'rgba(214,158,46,0.12)',  fill: 'var(--color-warning)' },
  red:    { track: 'rgba(248,81,73,0.12)',   fill: 'var(--signal-bearish)' },
}

export default function ScoreBar({ label, value, color = 'brand' }) {
  const pct = Math.min(100, Math.max(0, value || 0))
  const { track, fill } = COLOR_MAP[color] || COLOR_MAP.brand
  return (
    <div>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '0.25rem' }}>
        <span style={{ fontSize: '0.72rem', color: 'var(--color-text-secondary)' }}>{label}</span>
        <span style={{ fontSize: '0.72rem', fontWeight: 600, fontFamily: 'var(--font-mono)', color: 'var(--color-text-primary)' }}>{pct.toFixed(1)}</span>
      </div>
      <div style={{ height: '4px', borderRadius: '2px', background: track }}>
        <div style={{ height: '4px', borderRadius: '2px', background: fill, width: `${pct}%`, transition: 'width 0.3s ease' }} />
      </div>
    </div>
  )
}
