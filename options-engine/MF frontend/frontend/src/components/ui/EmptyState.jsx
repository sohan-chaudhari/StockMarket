/** Honest empty state — a reason, never a fabricated value. */
export default function EmptyState({ title = 'Nothing to show', reason, hint, className = '' }) {
  return (
    <div className={`flex flex-col items-center justify-center py-10 text-center ${className}`}>
      <div className="w-10 h-10 rounded-full border border-[rgba(255,255,255,0.08)] flex items-center justify-center mb-3">
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="#8A9CB5" strokeWidth="1.5" aria-hidden="true">
          <circle cx="12" cy="12" r="9" /><line x1="12" y1="8" x2="12" y2="12" /><line x1="12" y1="16" x2="12" y2="16" />
        </svg>
      </div>
      <p className="text-sm text-[#94A3B8]">{title}</p>
      {reason && <p className="text-xs text-[#8A9CB5] mt-1">{reason}</p>}
      {hint && <p className="text-xs text-[#8A9CB5] mt-1">{hint}</p>}
    </div>
  )
}
