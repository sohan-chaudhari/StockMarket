import { Link } from 'react-router-dom'
import { theme } from '../../../lib/theme'
import { Badge, EmptyState, Loader, Panel } from '../../ui'

const CAP_COLORS = {
  defensive: theme.accent.base,
  mid: theme.positive.base,
  small: theme.warning.base,
}

const SLEEVE_META = {
  equity: { label: 'Indian equity', color: theme.accent.base },
  overseas: { label: 'Overseas equity', color: theme.accent.light },
  gold: { label: 'Gold', color: theme.warning.base },
  silver: { label: 'Silver', color: '#B8C4D6' },
  debt: { label: 'Debt', color: theme.positive.base },
  arbitrage: { label: 'Arbitrage', color: theme.purple.base },
  other: { label: 'Other', color: theme.text.muted },
  cash: { label: 'Cash', color: '#5B6472' },
}
const SLEEVE_ORDER = ['equity', 'overseas', 'gold', 'silver', 'debt', 'arbitrage', 'other', 'cash']

function pct(v, d = 1) {
  return v === null || v === undefined ? '—' : `${(Number(v) * 100).toFixed(d)}%`
}

function CapMixBar({ mix }) {
  if (!mix || mix.not_applicable || !mix.realised) {
    return (
      <div className="text-[0.7rem]" style={{ color: theme.text.muted }}>
        {mix?.not_applicable
          ? `Cap mix not applicable — ${mix.reason || 'the selected sleeve is hybrid or single-fund'}.`
          : 'No cap mix for this selection.'}
      </div>
    )
  }
  const rows = ['defensive', 'mid', 'small'].map((k) => [k, Number(mix.realised[k] || 0)])
  return (
    <div>
      <div className="flex h-5 overflow-hidden rounded" role="img"
           aria-label="Cap mix: defensive, mid and small share of the selected equity">
        {rows.map(([k, v]) => (
          v > 0 ? (
            <div key={k} style={{ width: `${v * 100}%`, background: CAP_COLORS[k] }}
                 title={`${k} ${pct(v)}`} />
          ) : null
        ))}
      </div>
      <div className="mt-1.5 flex flex-wrap gap-3 text-[0.65rem]"
           style={{ color: theme.text.secondary }}>
        {rows.map(([k, v]) => (
          <span key={k} className="flex items-center gap-1">
            <span className="inline-block h-2 w-2 rounded-sm"
                  style={{ background: CAP_COLORS[k] }} />
            {k} {pct(v)}
          </span>
        ))}
        <span className="ml-auto" style={{ color: theme.text.muted }}>
          largest {pct(mix.max_weight)} of equity ·{' '}
          {mix.cap_satisfied ? 'within the 40%-of-equity cap' : 'cap not satisfied'}
        </span>
      </div>
      {(mix.missing || []).length ? (
        <div className="mt-1 text-[0.6rem]" style={{ color: '#C9B473' }}>
          missing group(s): {mix.missing.join(', ')} — the budget was renormalised.
        </div>
      ) : null}
    </div>
  )
}

function FundTable({ funds }) {
  return (
    <div className="overflow-x-auto rounded-lg border"
         style={{ borderColor: 'rgba(148,163,184,0.12)' }}>
      <table className="w-full border-collapse text-[0.75rem]"
             aria-label="Recommended funds with weight, tier and metrics">
        <thead>
          <tr style={{ background: 'rgba(148,163,184,0.06)' }}>
            {['#', 'Fund', 'Cap group', 'Tier', 'Weight', '3Y CAGR', 'Sharpe', 'TER'].map((h) => (
              <th key={h} className={`px-2 py-1.5 font-semibold ${h === 'Fund' ? 'text-left' : 'text-right'}`}
                  style={{ color: theme.text.muted }}>
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {funds.map((f, i) => {
            const w = Number(f.weight || 0)
            return (
              <tr key={f.scheme_id}
                  className="border-t"
                  style={{ borderColor: 'rgba(148,163,184,0.08)' }}>
                <td className="px-2 py-1.5 text-right tabular-nums"
                    style={{ color: theme.text.muted }}>{i + 1}</td>
                <td className="max-w-[320px] px-2 py-1.5">
                  <Link
                    to={f.scheme_code ? `/funds/${f.scheme_code}` : '#'}
                    className="block truncate font-medium hover:text-[#7BA8D0]"
                    style={{ color: theme.text.primary }}
                    title={f.fund_name}
                  >
                    {f.fund_name}
                  </Link>
                  <div className="truncate text-[0.65rem]" style={{ color: theme.text.muted }}>
                    {f.amc}
                  </div>
                </td>
                <td className="px-2 py-1.5 text-right" style={{ color: theme.text.secondary }}>
                  <div>{f.instrument_label || f.sub_sleeve || f.sleeve || '—'}</div>
                  <div className="text-[0.6rem]" style={{ color: theme.text.muted }}>
                    {f.sleeve || '—'}
                  </div>
                </td>
                <td className="px-2 py-1.5 text-right">
                  <Badge size="sm" variant={f.tier === 'Top' ? 'green' : 'blue'}>
                    {f.tier} {f.tier_score != null ? Math.round(f.tier_score) : ''}
                  </Badge>
                </td>
                <td className="px-2 py-1.5 text-right">
                  <div className="tabular-nums font-semibold" style={{ color: theme.accent.light }}>
                    {(w * 100).toFixed(1)}%
                  </div>
                  <div className="ml-auto mt-1 h-1 w-16 overflow-hidden rounded"
                       style={{ background: 'rgba(148,163,184,0.12)' }}>
                    <span className="block h-full rounded"
                          style={{ width: `${Math.min(w * 100, 100)}%`, background: theme.accent.base }} />
                  </div>
                </td>
                <td className="px-2 py-1.5 text-right tabular-nums" style={{ color: theme.text.secondary }}>
                  {pct(f.cagr_3y)}
                </td>
                <td className="px-2 py-1.5 text-right tabular-nums" style={{ color: theme.text.secondary }}>
                  {f.sharpe != null ? Number(f.sharpe).toFixed(2) : '—'}
                </td>
                <td className="px-2 py-1.5 text-right tabular-nums" style={{ color: theme.text.secondary }}>
                  {f.ter_percent != null ? `${Number(f.ter_percent).toFixed(2)}%` : '—'}
                </td>
              </tr>
            )
          })}
        </tbody>
      </table>
    </div>
  )
}

function EtfEvidence({ funds }) {
  const rows = (funds || []).filter((f) => f.etf_quality)
  if (!rows.length) return null
  const aum = (v) => {
    if (v == null) return '-'
    const n = Number(v)
    if (!Number.isFinite(n)) return '-'
    return n >= 1000 ? `₹${(n / 1000).toFixed(1)}k Cr` : `₹${n.toFixed(0)} Cr`
  }
  return (
    <div className="rounded-lg border px-3 py-2"
         style={{ borderColor: 'rgba(148,163,184,0.12)' }}>
      <div className="text-[0.65rem] font-semibold uppercase tracking-wide"
           style={{ color: theme.text.muted }}>
        ETF quality guard
      </div>
      <div className="mt-1 flex flex-col gap-1 text-[0.7rem]"
           style={{ color: theme.text.secondary }}>
        {rows.map((f) => {
          const q = f.etf_quality || {}
          const tracking = f.tracking_error
          return (
            <div key={f.scheme_id} className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
              <span style={{ color: theme.text.primary }}>{f.fund_name}</span>
              <span>{q.tier || f.tier} {q.score != null ? Number(q.score).toFixed(1) : ''}</span>
              <span>TER {f.ter_percent != null ? `${Number(f.ter_percent).toFixed(2)}%` : '-'}</span>
              <span>AUM {aum(f.aum_crores)}</span>
              <span>
                tracking {tracking != null
                  ? `${(Number(tracking) * 100).toFixed(2)}%`
                  : 'n/a (native benchmark absent)'}
              </span>
            </div>
          )
        })}
      </div>
      <p className="mt-1 text-[0.65rem] leading-relaxed" style={{ color: theme.text.muted }}>
        ETF score uses observed AUM (liquidity proxy), verified TER and native
        tracking error where available. Missing evidence is not imputed; a Top
        ETF requires both TER and native tracking. Exchange volume/bid-ask is
        not available.
      </p>
    </div>
  )
}

function SleeveAllocation({ result }) {
  const fromFunds = {}
  for (const f of result.funds || []) {
    const key = String(f.sleeve || 'other')
    fromFunds[key] = (fromFunds[key] || 0) + Number(f.weight || 0)
  }
  const weights = result.sleeve_weights && Object.keys(result.sleeve_weights).length
    ? result.sleeve_weights
    : fromFunds
  const target = result.target || {}
  const total = Object.values(weights).reduce((s, v) => s + Number(v || 0), 0) || 1
  const rows = SLEEVE_ORDER
    .filter((k) => Number(weights[k] || 0) > 0.0001)
    .map((k) => [k, Number(weights[k] || 0) / total, target[k]])
  const hasNonEquity = ['overseas', 'gold', 'silver'].some(
    (k) => Number(weights[k] || 0) > 0.0001,
  )

  return (
    <Panel
      title="Sleeve allocation"
      subtitle="Share of the selected book — Indian equity, overseas, gold and silver"
    >
      <div className="flex h-6 overflow-hidden rounded" role="img"
           aria-label="Sleeve allocation of the selected book">
        {rows.map(([k, v]) => (
          v > 0 ? (
            <div key={k} style={{ width: `${v * 100}%`, background: SLEEVE_META[k].color }}
                 title={`${SLEEVE_META[k].label} ${pct(v)}`} />
          ) : null
        ))}
      </div>
      <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-[0.65rem]"
           style={{ color: theme.text.secondary }}>
        {rows.map(([k, v, t]) => (
          <span key={k} className="flex items-center gap-1">
            <span className="inline-block h-2 w-2 rounded-sm"
                  style={{ background: SLEEVE_META[k].color }} />
            {SLEEVE_META[k].label} {pct(v)}
            {t != null && Math.abs(Number(t) - v) >= 0.005 ? (
              <span style={{ color: theme.text.muted }}>
                (target {pct(t)})
              </span>
            ) : null}
          </span>
        ))}
      </div>
      {!hasNonEquity ? (
        <p className="mt-2 text-[0.65rem] leading-relaxed" style={{ color: '#C9B473' }}>
          This book is 100% Indian equity. The active screen selected no gold, silver or
          overseas fund — usually because a filter or the available universe excludes those
          sleeves. It is not evidence that those sleeves are unavailable in the full universe.
        </p>
      ) : null}
    </Panel>
  )
}

export default function QueryResult({ result, loading, error }) {
  if (loading) {
    return (
      <div className="flex justify-center py-10">
        <Loader size={36} showLabel label="Running the query…" />
      </div>
    )
  }
  if (error) return <EmptyState title="Query failed" reason={error} />
  if (!result) {
    return (
      <Panel className="py-4">
        <EmptyState title="Build a query or pick a bucket"
                    reason="Choose any DNA and risk profile, or constrain AMCs, cap groups and metrics. We return the best book from that universe." />
      </Panel>
    )
  }
  const funds = result.funds || []
  const overlaps = result.overlap_flags || []
  const warnings = result.warnings || []

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-end justify-between gap-2">
        <div>
          <div className="text-[0.65rem] font-semibold uppercase tracking-wide"
               style={{ color: theme.text.muted }}>
            {result.tier_as_of ? `Snapshot ${result.tier_as_of}` : 'Certified universe'}
          </div>
          <h2 className="text-[1.05rem] font-semibold" style={{ color: theme.text.primary }}>
            Best book for this screen
          </h2>
          <div className="text-[0.7rem]" style={{ color: theme.text.secondary }}>
            {result.n_matched} matched · {result.n_funds} total funds
            {result.elapsed_ms != null ? ` · ${Number(result.elapsed_ms).toFixed(0)} ms` : ''}
            {result.cache?.hit ? ' · cached' : ''}
          </div>
        </div>
        <div className="flex flex-wrap gap-1.5">
          <Badge size="sm" variant="amber">exploratory screen</Badge>
          <Badge size="sm" variant="blue">risk {Math.round(result.risk_profile ?? 0)}</Badge>
          {result.cap_mix?.cap_satisfied ? (
            <Badge size="sm" variant="green">40% of equity held</Badge>
          ) : result.cap_mix ? (
            <Badge size="sm" variant="amber">equity cap not held</Badge>
          ) : null}
          {overlaps.length ? (
            <Badge size="sm" variant="amber">{overlaps.length} material flag(s)</Badge>
          ) : null}
        </div>
      </div>

      {!funds.length ? (
        <EmptyState title="No fund matches this query"
                    reason={warnings.join(' · ') || 'Relax one filter and try again.'} />
      ) : (
        <>
          <FundTable funds={funds} />
          <EtfEvidence funds={funds} />
          <SleeveAllocation result={result} />
        </>
      )}

      <div className="grid grid-cols-1 gap-3 xl:grid-cols-2">
        <Panel title="Cap mix" subtitle="Defensive / mid / small inside the equity sleeve">
          <CapMixBar mix={result.cap_mix} />
        </Panel>
        {overlaps.length ? (
          <Panel
            title="Overlap evidence"
            subtitle="Material high-confidence redundancy — not a holdings duplicate"
          >
            <div className="flex flex-col gap-1">
              {overlaps.map((o, i) => (
                <div key={`${o.a}-${o.b}-${i}`}
                     className="rounded border px-2 py-1 text-[0.7rem]"
                     style={{ borderColor: 'rgba(201,180,115,0.28)',
                              background: 'rgba(201,180,115,0.06)', color: theme.warning.light }}>
                  <span className="font-semibold">{o.a_name}</span> ~{' '}
                  <span className="font-semibold">{o.b_name}</span>
                  {' · '}{o.score != null ? `PRS ${Number(o.score).toFixed(1)}` : 'PRS not scored'}
                  {' — '}{o.reason}
                  {o.flag_type === 'structural' && (
                    <span className="ml-1 text-[0.65rem]" style={{ color: theme.text.muted }}>structural</span>
                  )}
                  {o.evidence_basis && (
                    <div className="mt-0.5 text-[0.65rem]" style={{ color: '#C9B473' }}>
                      {o.evidence_basis}{o.provisional ? ' · provisional' : ''}
                      {o.confidence_tier ? ` · confidence ${o.confidence_tier}` : ''}
                    </div>
                  )}
                </div>
              ))}
            </div>
            <p className="mt-2 text-[0.7rem] leading-relaxed" style={{ color: theme.text.muted }}>
              The fast screen has NAV and downside evidence, but not holdings, sector/cap profiles
              or disclosure coverage. This is not proof that two funds hold the same securities.
            </p>
          </Panel>
        ) : (
          <Panel title="Overlap evidence" subtitle="Pairwise returns similarity of the selected book">
            <div className="text-[0.7rem] leading-relaxed" style={{ color: theme.text.secondary }}>
              {result.overlap?.measured === true
                ? 'No material high-confidence redundancy detected in the available evidence. Holdings overlap was not loaded for this screen, so this is not a holdings-level clearance.'
                : 'Overlap was not measured: the selected funds do not share enough return history. This is not evidence of zero overlap.'}
            </div>
            {result.overlap?.threshold != null && (
              <div className="mt-1 text-[0.65rem]" style={{ color: theme.text.muted }}>
                PRS action threshold: {Number(result.overlap.threshold).toFixed(0)} · evidence: returns only.
              </div>
            )}
          </Panel>
        )}
      </div>

      {warnings.length ? (
        <div className="rounded border px-3 py-2 text-[0.65rem]"
             style={{ borderColor: 'rgba(201,180,115,0.2)',
                      background: 'rgba(201,180,115,0.05)', color: '#C9B473' }}>
          {warnings.map((w, i) => <div key={i}>• {w}</div>)}
        </div>
      ) : null}

      <p className="text-[0.6rem]" style={{ color: theme.text.muted }}>
        {result.disclosure}
      </p>
    </div>
  )
}
