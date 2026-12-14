const REASON_PHRASES = {
  NOT_APPLICABLE: 'Not applicable',
  NOT_REPORTED: 'Not reported',
  INSUFFICIENT_HISTORY: 'Insufficient history',
  BELOW_MIN_PEERS: 'Fewer than 8 peers',
  STALE_SOURCE: 'Source stale',
  UNVERIFIED: 'Unverified',
}

const SR_ONLY = {
  position: 'absolute',
  width: '1px',
  height: '1px',
  padding: 0,
  margin: '-1px',
  overflow: 'hidden',
  clip: 'rect(0, 0, 0, 0)',
  whiteSpace: 'nowrap',
  border: 0,
}

export function reasonPhrase(reason) {
  return REASON_PHRASES[reason] || REASON_PHRASES.NOT_REPORTED
}

/**
 * Honest missing-value cell. Exposes the full provenance envelope
 * `{ value, as_of_date, source, unavailable_reason }` via both `title` (hover
 * tooltip) and `aria-label` (screen reader), and links to /methodology for the
 * definition. Never renders a fabricated 0 or a bare dash.
 */
export default function DataUnavailable({ reason, asOf, source, value, className }) {
  const phrase = reasonPhrase(reason)
  const code = reason || 'NOT_REPORTED'
  const detail = [
    asOf ? `as of ${asOf}` : null,
    source ? `source: ${source}` : null,
  ].filter(Boolean).join(', ')
  const label = `Data unavailable — ${phrase} (${code})${detail ? ` · ${detail}` : ''} · Definition: /methodology`

  return (
    <span
      className={className}
      title={label}
      aria-label={label}
      role="note"
      data-unavailable-reason={code}
      data-value={value == null ? '' : String(value)}
      data-as-of-date={asOf || ''}
      data-source={source || ''}
      style={{
        display: 'inline-flex',
        alignItems: 'baseline',
        gap: '0.3rem',
        color: 'var(--text-muted)',
        fontSize: '0.7rem',
        fontStyle: 'italic',
        cursor: 'help',
      }}
    >
      <a
        href="/methodology"
        title={label}
        style={{ color: 'inherit', textDecoration: 'none', cursor: 'help' }}
      >
        Data unavailable
      </a>
      <span style={SR_ONLY}>{detail ? `${phrase} — ${detail}` : phrase}</span>
    </span>
  )
}
