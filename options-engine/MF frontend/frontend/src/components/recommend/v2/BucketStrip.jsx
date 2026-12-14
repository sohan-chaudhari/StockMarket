import { useMemo, useState } from 'react'
import { theme } from '../../../lib/theme'

/**
 * 25 pre-built buckets as a compact risk × DNA matrix — the screener's "pre-built"
 * idea, without 25 tall cards in the left rail.
 */
export default function BucketStrip({ buckets, onSelect }) {
  const [selected, setSelected] = useState(null)
  const tags = useMemo(
    () => [...new Set((buckets || []).map((b) => b.tag))],
    [buckets],
  )
  const risks = useMemo(
    () => [...new Set((buckets || []).map((b) => b.risk))].sort((a, b) => a - b),
    [buckets],
  )
  const byKey = useMemo(() => {
    const m = new Map()
    for (const b of buckets || []) m.set(`${b.risk}-${b.tag}`, b)
    return m
  }, [buckets])
  if (!buckets?.length) return null

  return (
    <section className="rounded-xl border p-3"
             style={{ borderColor: 'rgba(148,163,184,0.14)', background: theme.background.secondary }}
             aria-label="Pre-built screen buckets">
      <div className="mb-2">
        <div className="text-[0.7rem] font-semibold" style={{ color: theme.text.primary }}>
          Pre-built screens
        </div>
        <div className="text-[0.65rem]" style={{ color: theme.text.muted }}>
          risk × DNA · click to load
        </div>
      </div>
      <div className="grid items-center gap-1"
           style={{ gridTemplateColumns: `auto repeat(${tags.length}, minmax(0, 1fr))` }}>
        <span />
        {tags.map((t) => (
          <span key={t} className="text-center text-[0.6rem]"
                style={{ color: theme.text.muted }}>{t}</span>
        ))}
        {risks.map((r) => (
          <div key={r} className="contents">
            <span className="pr-1 text-right text-[0.6rem]" style={{ color: theme.text.muted }}>
              {r}
            </span>
            {tags.map((t) => {
              const b = byKey.get(`${r}-${t}`)
              const key = `${r}-${t}`
              const on = selected === key
              return (
                <button
                  key={key}
                  type="button"
                  disabled={!b}
                  onClick={() => {
                    if (!b) return
                    setSelected(key)
                    onSelect(b)
                  }}
                  aria-pressed={on}
                  aria-label={b
                    ? `${t} bucket, risk ${r}${b.funds?.[0]?.fund_name ? `, top fund ${b.funds[0].fund_name}` : ''}`
                    : `${t} bucket, risk ${r}, unavailable`}
                  title={b ? `${t} · risk ${r} · ${(b.funds?.[0]?.fund_name) || ''}` : ''}
                  className="h-5 rounded text-[0.65rem] font-semibold transition-colors"
                  style={{
                    background: on ? theme.accent.bgSoft : 'rgba(148,163,184,0.08)',
                    color: on ? theme.accent.light : theme.text.muted,
                    border: `1px solid ${on ? theme.accent.border : 'rgba(148,163,184,0.12)'}`,
                  }}
                >
                  {b ? '•' : ''}
                </button>
              )
            })}
          </div>
        ))}
      </div>
    </section>
  )
}
