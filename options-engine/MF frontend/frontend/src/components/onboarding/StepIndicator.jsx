export default function StepIndicator({ current, total }) {
  return (
    <div className="flex items-center gap-1.5" role="progressbar" aria-valuenow={current + 1} aria-valuemin={1} aria-valuemax={total}>
      {Array.from({ length: total }).map((_, i) => (
        <div
          key={i}
          className="h-1 rounded-full transition-all"
          style={{
            width: i <= current ? '28px' : '14px',
            background: i < current ? '#4A7FB3' : i === current ? 'rgba(74,127,179,0.6)' : 'rgba(255,255,255,0.1)',
          }}
        />
      ))}
    </div>
  )
}
