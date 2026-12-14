import React, { useMemo, useState } from 'react'
import { EmptyState } from './States'
import { DataUnavailable, reasonText } from './Provenance'
import Panel from './Panel'
import { EM_DASH } from '../../utils/format'

/**
 * DataTable — the one sortable table (TB-01 / TB-02 / TB-06 / TB-07).
 *
 * The audit's U-06: tables were re-implemented inline in 8+ files with different
 * header sizes, different missing-value conventions, different CSV behaviour and
 * no accessibility. `StrikeDataTable` already solved the hardest parts (ARIA sort,
 * sticky header, CSV export); this promotes it to a general primitive that also
 * handles:
 *
 *  - **`caption`** — a visually hidden `<caption>` so the table is announced with a
 *    name (the reference's `.matrix-table` does this; none of ours did).
 *  - **`emptyState`** — a real empty state instead of rendering nothing.
 *  - **units in the header** — `unit` renders once per column (`OI (L)`) instead of
 *    repeating a suffix on every cell (TB-06).
 *  - **CSV** with a stable filename and raw (unformatted) values, since formatted
 *    strings carry units a spreadsheet cannot parse (TB-07).
 *
 * Accessibility contract (do not regress — pinned by `tableA11y.test.js`):
 *  - `<th aria-sort="ascending|descending|none">` with a real `<button>` inside;
 *  - `scope="col"` on every header cell;
 *  - sticky header inside the scroll region at `--z-table-sticky`.
 *
 * columns: [{ key, label, align?, width?, fmt?: (v, row) => node,
 *             color?: (v, row) => css, sortable?, csv? }]
 */
function toCsv(columns, rows) {
  const esc = (v) => {
    const s = v == null ? '' : String(v)
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
  }
  const cols = columns.filter((c) => c.csv !== false)
  const header = cols.map((c) => esc(c.csvLabel || c.label)).join(',')
  const lines = rows.map((row) => cols.map((c) => esc(row[c.key])).join(','))
  return [header, ...lines].join('\n')
}

function downloadCsv(filename, csvText) {
  const blob = new Blob([csvText], { type: 'text/csv;charset=utf-8;' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename.endsWith('.csv') ? filename : `${filename}.csv`
  document.body.appendChild(a)
  a.click()
  document.body.removeChild(a)
  URL.revokeObjectURL(url)
}

export default function DataTable({
  columns,
  rows,
  caption,
  defaultSortKey,
  defaultSortDesc = true,
  maxHeight,
  exportName,
  minWidth = '640px',
  emptyTitle = 'No rows to show',
  emptyReason,
  // TB-05: when the response told us *why* it has no data, an empty cell can say so
  // instead of showing a bare dash. Never invented — passed straight through.
  unavailableReason,
  density = 'comfortable',   // 'comfortable' | 'compact'
  style,
}) {
  const [sortKey, setSortKey] = useState(defaultSortKey || columns[0]?.key)
  const [sortDesc, setSortDesc] = useState(defaultSortDesc)

  const sorted = useMemo(() => {
    const copy = [...(rows || [])]
    const col = columns.find((c) => c.key === sortKey)
    if (col && col.sortable === false) return copy
    copy.sort((a, b) => {
      const av = a[sortKey]
      const bv = b[sortKey]
      if (av == null && bv == null) return 0
      if (av == null) return 1
      if (bv == null) return -1
      if (typeof av === 'string') return sortDesc ? bv.localeCompare(av) : av.localeCompare(bv)
      return sortDesc ? bv - av : av - bv
    })
    return copy
  }, [rows, sortKey, sortDesc, columns])

  if (!rows || rows.length === 0) {
    return (
      <div className="glass-panel panel panel--compact" style={{...style}}>
        <EmptyState
          title={emptyTitle}
          reason={reasonText(unavailableReason) || emptyReason}
          compact
        />
      </div>
    )
  }

  const toggleSort = (key) => {
    if (key === sortKey) setSortDesc((d) => !d)
    else {
      setSortKey(key)
      setSortDesc(true)
    }
  }

  // Measured against the served reference: header 13px, cell 14px, cell padding 14px.
  // The options chain keeps its own denser floor (TB-03) because 15 columns must fit;
  // every generic table now matches the reference exactly.
  const pad = density === 'compact' ? '0.35rem 0.55rem' : '0.55rem 0.75rem'

  return (
    <div style={style}>
      {exportName && (
        <div style={{ display: 'flex', justifyContent: 'flex-end', marginBottom: '0.4rem' }}>
          <button
            type="button"
            onClick={() => downloadCsv(exportName, toCsv(columns, sorted))}
            style={{
              fontSize: 'var(--type-sm)', padding: '0.25rem 0.6rem', borderRadius: 'var(--radius-sm)',
              background: 'rgba(255,255,255,0.03)', border: '1px solid var(--color-border)',
              color: 'var(--text-secondary)', fontFamily: 'var(--font-mono)', cursor: 'pointer',
            }}
          >
            Export CSV
          </button>
        </div>
      )}
      <div style={{ overflowX: 'auto', overflowY: 'auto', maxHeight }}>
        <table style={{ borderCollapse: 'collapse', width: '100%', minWidth }}>
          {caption ? <caption className="sr-only">{caption}</caption> : null}
          <thead style={{ position: 'sticky', top: 0, background: 'var(--color-bg-primary)', zIndex: 'var(--z-table-sticky)' }}>
            <tr style={{ borderBottom: '1px solid var(--color-border)' }}>
              {columns.map((col) => (
                <th
                  key={col.key}
                  scope="col"
                  aria-sort={col.sortable === false ? undefined : sortKey === col.key ? (sortDesc ? 'descending' : 'ascending') : 'none'}
                  style={{
                    padding: 0,
                    textAlign: col.align || 'right',
                    whiteSpace: 'nowrap',
                    width: col.width,
                    background: 'var(--color-bg-primary)',
                  }}
                >
                  {col.sortable === false ? (
                    <span style={{
                      display: 'block', height: 36, lineHeight: '36px', padding: '0 0.75rem', fontSize: 'var(--type-sm)',
                      fontWeight: 600, textTransform: 'uppercase', letterSpacing: '0.02em',
                      color: 'var(--text-muted)', textAlign: col.align || 'right',
                    }}>
                      {col.label}{col.unit ? ` (${col.unit})` : ''}
                    </span>
                  ) : (
                    <button
                      type="button"
                      onClick={() => toggleSort(col.key)}
                      style={{
                        // D-25c: padding alone made this 37px, one pixel outside the
                        // control scale; the header row is now exactly 36px.
                        display: 'block', width: '100%', height: 36, padding: '0 0.75rem',
                        background: 'none', border: 'none', fontSize: 'var(--type-sm)', fontWeight: 600,
                        fontFamily: 'var(--font-body)', letterSpacing: '0.02em', textTransform: 'uppercase',
                        textAlign: col.align || 'right',
                        color: sortKey === col.key ? 'var(--color-accent-blue)' : 'var(--text-muted)',
                        cursor: 'pointer', whiteSpace: 'nowrap',
                      }}
                    >
                      {col.label}{col.unit ? ` (${col.unit})` : ''}{sortKey === col.key ? (sortDesc ? ' ▼' : ' ▲') : ''}
                    </button>
                  )}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {sorted.map((row, i) => (
              <tr
                // A strike alone is not unique — the chain and screener carry both a
                // CE and a PE at the same strike, which React flags as duplicate keys.
                key={row.id ?? (row.strike != null ? `${row.strike}-${row.option_type ?? i}` : i)}
                className="is-row"
                style={{ borderBottom: '1px solid var(--color-border)' }}
              >
                {columns.map((col) => {
                  const v = row[col.key]
                  const display = col.fmt
                    ? col.fmt(v, row)
                    : (v == null ? <DataUnavailable reason={unavailableReason} /> : v)
                  const color = col.color ? col.color(v, row) : 'var(--text-primary-alt)'
                  return (
                    <td
                      key={col.key}
                      style={{
                        padding: pad,
                        fontSize: 'var(--type-body)',
                        fontFamily: 'var(--font-mono)',
                        fontVariantNumeric: 'tabular-nums',
                        whiteSpace: 'nowrap',
                        textAlign: col.align || 'right',
                        color,
                      }}
                    >
                      {display}
                    </td>
                  )
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  )
}
