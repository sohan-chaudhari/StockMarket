import { useMemo } from 'react'
import { theme } from '../../lib/theme'
import { formatSigned, toNum } from '../../lib/format'
import { VizEmpty, withAlpha } from './_shared'

/**
 * Small funds × factors heatmap with a diverging colour scale centred at 0.
 * Implemented as a semantic table (heatmaps are not a native recharts chart)
 * so cells tile cleanly and long factor lists scroll horizontally.
 *
 * funds:   [{ id, name/label, ticker?, isTarget?, factors: { [key]: number|null } }]
 * factors: [{ key, label }]
 */
export default function PeerFactorHeatmap({ funds, factors, asOfDate, minDomain = 1.5 }) {
  const keys = useMemo(() => (factors || []).filter((f) => f && f.key), [factors])

  const { domain, validRows } = useMemo(() => {
    const rows = (funds || []).filter((f) => keys.some((k) => toNum(f?.factors?.[k.key]) != null))
    const all = rows.flatMap((f) => keys.map((k) => toNum(f.factors[k.key]))).filter((v) => v != null)
    const maxAbs = all.length ? Math.max(...all.map((v) => Math.abs(v))) : 0
    return { domain: Math.max(minDomain, Math.ceil(maxAbs * 1.2 * 10) / 10), validRows: rows }
  }, [funds, keys, minDomain])

  if (validRows.length === 0 || keys.length === 0) {
    return <VizEmpty title="No factor data" hint="Peer factor z-scores are not available for this comparison." />
  }

  const cellColor = (v) => {
    if (v == null) return 'transparent'
    const t = Math.min(1, Math.abs(v) / domain)
    if (v > 0) return withAlpha(theme.positive.base, 0.07 + t * 0.5)
    if (v < 0) return withAlpha(theme.negative.base, 0.07 + t * 0.5)
    return 'rgba(148,163,184,0.1)'
  }

  return (
    <div className="w-full">
      <div className="overflow-x-auto">
        <table className="w-full min-w-[520px] border-collapse text-xs" aria-label="Peer factor z-score heatmap">
          <caption className="sr-only">Peer factor z-score heatmap: funds (rows) by factors (columns)</caption>
          <thead>
            <tr>
              <th
                scope="col"
                className="sticky left-0 z-10 px-2 py-2 text-left text-[10px] font-semibold uppercase tracking-wider"
                style={{ background: theme.background.card, color: theme.text.muted }}
              >
                {asOfDate ? `Fund · ${asOfDate}` : 'Fund'}
              </th>
              {keys.map((f) => (
                <th key={f.key} scope="col" className="px-2 py-2 text-center text-[10px] font-semibold uppercase tracking-wider" style={{ color: theme.text.secondary }}>
                  {f.label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {validRows.map((fund) => {
              const label = fund.name || fund.ticker || fund.id
              return (
                <tr key={fund.id ?? label} className="group">
                  <td className="sticky left-0 z-10 whitespace-nowrap px-2 py-1.5" style={{ background: theme.background.card }}>
                    <div className="flex items-center gap-2">
                      <span className="font-mono text-[11px] font-semibold" style={{ color: fund.isTarget ? theme.accent.base : theme.text.primary }}>
                        {label}
                      </span>
                      {fund.isTarget ? (
                        <span className="rounded border px-1.5 py-0.5 text-[9px] font-semibold" style={{ color: theme.accent.base, borderColor: theme.accent.border, background: theme.accent.bgSoft }}>
                          TARGET
                        </span>
                      ) : null}
                    </div>
                  </td>
                  {keys.map((k) => {
                    const v = toNum(fund.factors?.[k.key])
                    return (
                      <td key={k.key} className="p-1">
                        <div
                          className="flex h-8 items-center justify-center rounded-md border border-transparent transition-colors group-hover:border-white/10"
                          style={{ background: cellColor(v) }}
                          title={v != null ? `${label} · ${k.label}: ${formatSigned(v)} z` : `${label} · ${k.label}: —`}
                        >
                          <span className="font-mono text-[11px] font-medium tabular-nums" style={{ color: v == null ? theme.text.muted : theme.text.primary }}>
                            {v != null ? formatSigned(v) : '—'}
                          </span>
                        </div>
                      </td>
                    )
                  })}
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
      <div className="mt-2 flex flex-wrap items-center gap-4 px-1">
        <span className="text-[9px]" style={{ color: theme.text.muted }}>z-score diverging scale · 0 = universe mean</span>
        <span className="flex items-center gap-1.5 text-[9px]" style={{ color: theme.text.muted }}>
          <span className="h-2 w-3 rounded-sm" style={{ background: withAlpha(theme.positive.base, 0.5) }} /> Above mean
        </span>
        <span className="flex items-center gap-1.5 text-[9px]" style={{ color: theme.text.muted }}>
          <span className="h-2 w-3 rounded-sm" style={{ background: withAlpha(theme.negative.base, 0.5) }} /> Below mean
        </span>
      </div>
    </div>
  )
}
