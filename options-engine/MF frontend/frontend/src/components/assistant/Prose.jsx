import { Fragment } from 'react'

/** Inline markdown: **bold** only (no HTML, no injection). */
function Inline({ text }) {
  const parts = String(text).split(/(\*\*[^*]+\*\*)/g)
  return parts.map((part, i) =>
    part.startsWith('**') && part.endsWith('**') && part.length > 4 ? (
      <strong key={i}>{part.slice(2, -2)}</strong>
    ) : (
      <Fragment key={i}>{part}</Fragment>
    ),
  )
}

const BULLET_RE = /^\s*([-*•]|\d+[.)])\s+/

/**
 * Renders assistant prose: paragraphs split on blank lines, bullet/numbered lists,
 * and inline **bold**. The SAME renderer is used while streaming and for the final
 * answer, so the format never changes mid-stream.
 */
export default function Prose({ text, className = '' }) {
  const blocks = String(text || '').split(/\n{2,}/)
  return (
    <div className={className}>
      {blocks.map((block, bi) => {
        const lines = block.split('\n')
        const nonEmpty = lines.filter((l) => l.trim())
        const isList = nonEmpty.length > 1 && nonEmpty.every((l) => BULLET_RE.test(l))
        if (isList) {
          return (
            <ul key={bi} className="assistant-prose-list">
              {nonEmpty.map((l, li) => (
                <li key={li}>
                  <Inline text={l.replace(BULLET_RE, '')} />
                </li>
              ))}
            </ul>
          )
        }
        return (
          <p key={bi} className="assistant-paragraph">
            <Inline text={block} />
          </p>
        )
      })}
    </div>
  )
}
