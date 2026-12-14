import { useEffect, useState } from 'react'
import { theme } from '../../lib/theme'
import { COMPARE_SECTIONS } from '../../lib/compareSections'

/**
 * SectionNav — a sticky in-page navigator for the (long) comparison page. Links
 * scroll to the panel anchors and the active section is highlighted as you read,
 * so a 12-panel page stays navigable.
 */

export default function SectionNav({ sections = COMPARE_SECTIONS, onPrint }) {
  const [active, setActive] = useState(sections[0]?.id)

  useEffect(() => {
    const els = sections
      .map((s) => document.getElementById(s.id))
      .filter(Boolean)
    if (!els.length || typeof IntersectionObserver === 'undefined') return undefined
    const observer = new IntersectionObserver(
      (entries) => {
        const visible = entries
          .filter((e) => e.isIntersecting)
          .sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top)
        if (visible[0]) setActive(visible[0].target.id)
      },
      { rootMargin: '-96px 0px -60% 0px', threshold: 0 },
    )
    els.forEach((el) => observer.observe(el))
    return () => observer.disconnect()
  }, [sections])

  function jump(e, id) {
    e.preventDefault()
    document.getElementById(id)?.scrollIntoView({ behavior: 'smooth', block: 'start' })
  }

  return (
    <nav
      aria-label="Comparison sections"
      className="sticky top-0 z-30 -mx-1 mb-4 flex flex-wrap items-center gap-1 rounded-lg border px-2 py-1.5 backdrop-blur"
      style={{ borderColor: 'rgba(148,163,184,0.1)', background: 'rgba(10,10,10,0.82)' }}
    >
      {sections.map((s) => {
        const on = active === s.id
        return (
          <a
            key={s.id}
            href={`#${s.id}`}
            onClick={(e) => jump(e, s.id)}
            aria-current={on ? 'true' : undefined}
            className="rounded px-2 py-1 text-[0.7rem] font-medium transition-colors"
            style={{
              background: on ? theme.accent.bgSoft : 'transparent',
              color: on ? theme.accent.light : theme.text.muted,
            }}
          >
            {s.label}
          </a>
        )
      })}
      {onPrint && (
        <button
          type="button"
          onClick={onPrint}
          className="ml-auto rounded px-2 py-1 text-[0.7rem] font-medium transition-colors"
          style={{ color: theme.text.muted }}
          title="Print or save as PDF"
        >
          Print / PDF
        </button>
      )}
    </nav>
  )
}
