export default function OptionCard({ option, selected, onSelect }) {
  return (
    <button
      type="button"
      onClick={() => onSelect(option.value)}
      aria-pressed={selected}
      className={`w-full rounded-lg border px-4 py-3.5 text-left transition-colors ${
        selected
          ? 'border-[rgba(74,127,179,0.45)] bg-[rgba(74,127,179,0.08)]'
          : 'border-[rgba(255,255,255,0.08)] bg-[rgba(255,255,255,0.02)] hover:bg-[rgba(255,255,255,0.04)]'
      }`}
    >
      <div className="text-[0.9rem] font-semibold text-[#E5E7EB]">{option.label}</div>
      <div className="mt-1 text-[0.8rem] leading-relaxed text-[#8A9CB5]">{option.description}</div>
    </button>
  )
}
