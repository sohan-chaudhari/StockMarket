import React from 'react'
import DataTable from '../../components/ui/DataTable'

// Reusable sortable strike-level data table — the "raw data" tier of the
// progressive-disclosure ladder (visuals first, table last, for traders who
// want to verify or export the exact numbers behind a chart).
//
// TB-01: this was the platform's only accessible table, and the other tables were
// re-implemented inline. It is now a thin wrapper over `components/ui/DataTable`,
// so the six sections that already import it keep working unchanged while gaining
// the shared caption, empty state, CSV naming and unit-in-header support.
//
// columns: [{key, label, align?, fmt?: (v) => string, color?: (v) => string}]
// rows: [{strike, ...}]
// exportName: optional filename (without extension) — when present, shows
// an "Export CSV" button that downloads the currently-sorted rows with raw
// (unformatted) values, since formatted display strings often carry units
// ("2.34 Cr") that are awkward to re-parse in a spreadsheet.
export default function StrikeDataTable({
  columns,
  rows,
  defaultSortKey,
  defaultSortDesc = true,
  maxHeight = 260,
  exportName,
  caption,
  unavailableReason,
}) {
  return (
    <DataTable
      columns={columns}
      rows={rows}
      defaultSortKey={defaultSortKey}
      defaultSortDesc={defaultSortDesc}
      maxHeight={maxHeight}
      exportName={exportName}
      caption={caption}
      unavailableReason={unavailableReason}
      minWidth="640px"
      emptyTitle="No rows to show"
      emptyReason="This view has no data yet for the current selection."
    />
  )
}
