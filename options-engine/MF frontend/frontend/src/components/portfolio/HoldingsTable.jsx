import { Badge, Button, Panel, EmptyState } from '../ui'
import { Plus, ClockCounterClockwise } from '../icons'
import { theme } from '../../lib/theme'
import { formatINR, formatNum, formatPct, toNum } from '../../lib/format'

/**
 * The holdings table. Every cell is either a real computed value or an explicit `—`;
 * an estimated cost basis is labelled, never rendered as exact (ADR-056/057).
 */

function num(value, digits = 3) {
  const n = toNum(value)
  return n == null ? '—' : formatNum(n, digits)
}

function money(value) {
  const n = toNum(value)
  return n == null ? '—' : formatINR(n, 0)
}

function gainCell(value) {
  const n = toNum(value)
  if (n == null) return { text: '—', color: theme.text.muted }
  return {
    text: `${n > 0 ? '+' : ''}${formatINR(n, 0)}`,
    color: n > 0 ? theme.positive.base : n < 0 ? theme.negative.base : theme.text.primary,
  }
}

export default function HoldingsTable({ holdings = [], onAddForFund, onViewTransactions, id }) {
  if (!holdings.length) {
    return (
      <Panel title="Holdings">
        <EmptyState title="Nothing held" reason="Add a purchase to populate this table." />
      </Panel>
    )
  }

  return (
    <Panel
      id={id}
      title="Holdings"
      subtitle="Units × latest NAV, with FIFO cost basis and per-fund XIRR"
      bodyClassName="!px-0"
    >
      <div className="overflow-x-auto">
        <table className="w-full min-w-[900px] text-left">
          <thead>
            <tr className="text-[10px] uppercase tracking-wider" style={{ color: theme.text.muted }}>
              <th className="px-5 py-2 font-medium">Fund</th>
              <th className="px-3 py-2 text-right font-medium">Units</th>
              <th className="px-3 py-2 text-right font-medium">NAV</th>
              <th className="px-3 py-2 text-right font-medium">Value</th>
              <th className="px-3 py-2 text-right font-medium">Invested</th>
              <th className="px-3 py-2 text-right font-medium">Gain</th>
              <th className="px-3 py-2 text-right font-medium">Weight</th>
              <th className="px-3 py-2 text-right font-medium">XIRR</th>
              <th className="px-5 py-2 text-right font-medium">Actions</th>
            </tr>
          </thead>
          <tbody>
            {holdings.map((h) => {
              const gain = gainCell(h.unrealised_gain)
              const missing = h.nav_missing || h.value == null
              return (
                <tr
                  key={h.scheme_id}
                  className="border-t align-middle"
                  style={{ borderColor: theme.border.whiteLow }}
                >
                  <td className="px-5 py-2.5">
                    <div className="flex flex-col gap-0.5">
                      <span className="text-[12px] font-medium" style={{ color: theme.text.primary }}>
                        {h.scheme_name ?? `Scheme ${h.scheme_id}`}
                      </span>
                      <span className="flex items-center gap-1.5 text-[10px]" style={{ color: theme.text.muted }}>
                        {h.scheme_category ?? '—'}
                        {h.units_is_estimated && <Badge variant="amber">estimated</Badge>}
                        {missing && <Badge variant="red">no NAV</Badge>}
                      </span>
                    </div>
                  </td>
                  <td className="px-3 py-2.5 text-right font-mono text-[11px] tabular-nums" style={{ color: theme.text.secondary }}>
                    {num(h.units)}
                  </td>
                  <td className="px-3 py-2.5 text-right font-mono text-[11px] tabular-nums" style={{ color: theme.text.secondary }}>
                    {num(h.nav, 4)}
                    {h.nav_date && (
                      <div className="text-[9px]" style={{ color: theme.text.muted }}>{h.nav_date}</div>
                    )}
                  </td>
                  <td className="px-3 py-2.5 text-right font-mono text-[11px] tabular-nums" style={{ color: theme.text.primary }}>
                    {money(h.value)}
                  </td>
                  <td className="px-3 py-2.5 text-right font-mono text-[11px] tabular-nums" style={{ color: theme.text.secondary }}>
                    {money(h.invested_cost)}
                  </td>
                  <td className="px-3 py-2.5 text-right font-mono text-[11px] tabular-nums" style={{ color: gain.color }}>
                    {gain.text}
                    {toNum(h.unrealised_gain) != null && toNum(h.invested_cost) > 0 && (
                      <div className="text-[9px]" style={{ color: gain.color }}>
                        {formatPct((toNum(h.unrealised_gain) / toNum(h.invested_cost)) * 100, 1)}
                      </div>
                    )}
                  </td>
                  <td className="px-3 py-2.5 text-right font-mono text-[11px] tabular-nums" style={{ color: theme.text.secondary }}>
                    {toNum(h.weight_pct) == null ? '—' : `${toNum(h.weight_pct).toFixed(1)}%`}
                  </td>
                  <td className="px-3 py-2.5 text-right font-mono text-[11px] tabular-nums"
                    title={h.xirr_reason || undefined}
                    style={{
                      color: toNum(h.xirr_pct) > 0 ? theme.positive.base : toNum(h.xirr_pct) < 0 ? theme.negative.base : theme.text.secondary,
                      cursor: h.xirr_reason ? 'help' : 'default',
                      textDecoration: h.xirr_reason ? 'underline dotted' : 'none',
                      textUnderlineOffset: '3px',
                    }}>
                    {toNum(h.xirr_pct) == null ? '—' : formatPct(h.xirr_pct, 1)}
                  </td>
                  <td className="px-5 py-2.5">
                    <div className="flex items-center justify-end gap-1">
                      {onAddForFund && (
                        <Button variant="subtle" size="icon"
                          title="Add another transaction for this fund"
                          onClick={() => onAddForFund(h)}>
                          <Plus size={14} />
                        </Button>
                      )}
                      {onViewTransactions && (
                        <Button variant="subtle" size="icon"
                          title="See this fund's transactions"
                          onClick={() => onViewTransactions(h)}>
                          <ClockCounterClockwise size={14} />
                        </Button>
                      )}
                    </div>
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
    </Panel>
  )
}
