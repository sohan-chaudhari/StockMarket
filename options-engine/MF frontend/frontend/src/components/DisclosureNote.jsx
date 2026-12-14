/**
 * Small, reusable disclosure line for tier/score surfaces.
 * "Risk screen, not a forecast · as of {asOf} · source {source}"
 *
 * Keeps the honesty rules (METHODOLOGY) visible next to any quality/tier
 * number without restyling the surrounding page.
 */
export default function DisclosureNote({
  asOf,
  source,
  note = 'Risk screen, not a forecast',
  className = '',
}) {
  const parts = [note]
  if (asOf) parts.push(`as of ${asOf}`)
  if (source) parts.push(`source ${source}`)

  return (
    <p
      role="note"
      className={`m-0 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[10px] leading-tight text-[#8A9CB5] ${className}`}
    >
      {parts.map((part, i) => (
        <span key={part} className="inline-flex items-center gap-1.5">
          {i > 0 && <span aria-hidden="true">·</span>}
          {part}
        </span>
      ))}
    </p>
  )
}
