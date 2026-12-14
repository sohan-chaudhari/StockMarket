/**
 * AllocationStrategies — the command card at the top of My Plan.
 *
 * One strategy, one book. The selector changes the strategy by re-running the
 * authoritative plan; the allocation and measured diversification come from that
 * same saved session. There is no second fund list in this component and no
 * frontend recomputation of weights.
 *
 * Layout (ADR-089): on desktop the card is three columns — allocation donut,
 * strategy explanation, measured diversification — with the overlapping pairs in
 * a compact strip underneath. The fund table is a separate full-width card.
 */
import { useMemo, useState } from 'react'
import { Panel, Badge, Button } from '../ui'
import DiversificationGauge from './DiversificationGauge'
import { donutSlicePath, toSlices, sliceArcs } from '../../lib/donut'
import { theme } from '../../lib/theme'

/* ── Donut ─────────────────────────────────────────────────────────────────── */

export function SleeveDonut({ sleeves, centreTop, centreBottom, size = 208, ariaLabel }) {
  const [hover, setHover] = useState(null)
  const slices = useMemo(() => sliceArcs(toSlices(sleeves)), [sleeves])
  const cx = size / 2
  const cy = size / 2
  const rOuter = size / 2 - 6
  const rInner = rOuter * 0.62
  const active = slices.find((s) => s.key === hover)

  return (
    <div className="relative" style={{ width: size, height: size }}>
      <div role="img" aria-label={ariaLabel || 'Allocation donut chart'}>
        <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`}>
          <circle cx={cx} cy={cy} r={rOuter} fill="rgba(255,255,255,0.02)" />
          {slices.map((a) => (
            <path
              key={a.key}
              d={donutSlicePath(cx, cy, rOuter, rInner, a.start, a.end)}
              fill={a.color}
              opacity={hover == null || hover === a.key ? 0.92 : 0.35}
              style={{ transition: 'opacity 160ms ease', cursor: 'default' }}
              onMouseEnter={() => setHover(a.key)}
              onMouseLeave={() => setHover(null)}
              tabIndex={0}
              role="img"
              aria-label={`${a.label}: ${a.pct.toFixed(1)}% of the book`}
              onFocus={() => setHover(a.key)}
              onBlur={() => setHover(null)}
            />
          ))}
        </svg>
      </div>
      <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center text-center">
        {active ? (
          <>
            <div className="val-lg tabular-nums" style={{ color: active.color }}>{active.pct.toFixed(0)}%</div>
            <div className="label-xs mt-0.5" style={{ color: theme.text.primary }}>{active.label}</div>
          </>
        ) : (
          <>
            <div className="val-lg tabular-nums" style={{ color: theme.text.primary }}>{centreTop}</div>
            <div className="label-xs mt-0.5">{centreBottom}</div>
          </>
        )}
      </div>
      {active && (
        <div
          className="pointer-events-none absolute left-1/2 -translate-x-1/2 rounded-md px-2 py-1 text-[0.7rem] font-medium whitespace-nowrap"
          style={{
            bottom: -4,
            background: 'rgba(11,11,11,0.96)',
            border: `1px solid ${active.color}55`,
            color: theme.text.primary,
          }}
        >
          {active.label} · {active.pct.toFixed(1)}%
        </div>
      )}
    </div>
  )
}

const nPct = (v, d = 1) => (v == null ? '—' : `${Number(v).toFixed(d)}%`)
const num = (v, d = 1) => (v == null ? '—' : Number(v).toFixed(d))

function realisedSleeves(funds) {
  const out = {}
  for (const f of funds || []) {
    const sleeve = f.sleeve || 'other'
    out[sleeve] = (out[sleeve] || 0) + Number(f.suggested_allocation_percent || 0) / 100
  }
  return out
}

function MetricLine({ label, value, hint, tone }) {
  return (
    <div className="flex items-baseline justify-between gap-2 border-b border-[rgba(148,163,184,0.07)] py-1 last:border-0">
      <span className="min-w-0">
        <span className="block text-[0.65rem]" style={{ color: theme.text.muted }}>{label}</span>
        {hint ? <span className="block text-[0.6rem]" style={{ color: theme.text.muted }}>{hint}</span> : null}
      </span>
      <span className="val-sm shrink-0 tabular-nums" style={{ color: tone || theme.text.primary }}>{value}</span>
    </div>
  )
}

function OverlapChip({ pair }) {
  const high = Number(pair.score) >= 88
  const name = `${pair.a_name || pair.a} × ${pair.b_name || pair.b}`
  return (
    <span
      className="inline-flex max-w-full items-center gap-1.5 rounded-full border px-2 py-0.5 text-[0.65rem]"
      title={`${name} · ${num(pair.score)} PRS`}
      style={{
        borderColor: high ? 'rgba(232,145,145,0.30)' : 'rgba(201,180,115,0.22)',
        background: high ? 'rgba(232,145,145,0.06)' : 'rgba(201,180,115,0.04)',
        color: theme.text.secondary,
      }}
    >
      <span className="max-w-[260px] truncate">{name}</span>
      <strong className="shrink-0 tabular-nums" style={{ color: high ? theme.negative.light : theme.warning.light }}>
        {num(pair.score)} PRS
      </strong>
    </span>
  )
}

export default function AllocationStrategies({
  allocation,
  funds = [],
  nFunds,
  strategyIndex,
  onStrategyChange,
  onNFundsChange,
  onRegenerate,
  generating,
}) {
  const strategies = allocation?.strategies || []
  const meta = allocation?.strategy_meta
  const unavailable = allocation?.unavailable_sleeves || []

  let scoreTopIndex = 0
  strategies.forEach((s, i) => {
    if ((s.score ?? -1) > (strategies[scoreTopIndex]?.score ?? -1)) scoreTopIndex = i
  })
  const [localSelected, setLocalSelected] = useState(null)
  const recommendedIndex = typeof strategyIndex === 'number' ? strategyIndex : scoreTopIndex
  const controlled = typeof onStrategyChange === 'function'
  const idx = controlled ? recommendedIndex : (localSelected ?? recommendedIndex)
  const active = strategies[idx]

  if (!strategies.length) {
    return (
      <Panel title="My allocation strategy" subtitle="The optimiser's constructed book" className="animate-fade-in">
        <div className="text-[0.8rem] leading-relaxed" style={{ color: theme.text.muted }}>
          No strategy search has been run for this recommendation. Regenerate to search the
          candidate universe and rank the best 2–8 fund combinations for your profile.
        </div>
        {onRegenerate && (
          <Button size="sm" variant="primary" className="mt-3" onClick={onRegenerate} disabled={generating}>
            {generating ? 'Regenerating…' : 'Run the optimiser'}
          </Button>
        )}
      </Panel>
    )
  }

  const isRecommended = idx === recommendedIndex
  const realised = realisedSleeves(funds)
  const displaySleeves = Object.keys(realised).length ? realised : active.sleeves
  const realisedEqPct = (
    (Number(displaySleeves.equity || 0) + Number(displaySleeves.overseas || 0)) * 100
  )
  const targetEqPct = Number(active.equity_pct || 0)
  const targetGap = Math.abs(realisedEqPct - targetEqPct)
  const div = allocation?.diversification || {}
  const score = div.score || {}
  const measured = div.measured || {}
  const coverage = div.holdings_coverage || {}
  const redundant = div.redundancy || {}
  const fallbackPairs = (redundant.pairs || [])
    .filter((p) => p && Number(p.score) >= 65)
    .map((p) => ({
      a: p.a, b: p.b, a_name: p.a_name, b_name: p.b_name,
      score: p.score, category: p.category,
    }))
  const overlapping = (score.overlapping_pairs?.length ? score.overlapping_pairs : fallbackPairs)
  const effectiveBets = measured.effective_bets
  const checkable = coverage.checkable_for_overlap
  const nCoverage = coverage.n_funds ?? funds.length
  const scoreGood = score.status === 'ok'

  return (
    <Panel
      title="My allocation strategy"
      subtitle="One saved book — allocation, quality and measured overlap"
      action={meta ? <Badge size="sm">v{meta.version} · {meta.n_combinations_scored} combos</Badge> : null}
      className="animate-fade-in"
    >
      <div className="mb-3 flex flex-wrap items-end gap-2.5">
        <label className="flex flex-col gap-1">
          <span className="label-xs">Strategy</span>
          <select
            aria-label="Strategy"
            disabled={generating}
            value={idx}
            onChange={(e) => {
              const i = Number(e.target.value)
              if (controlled) onStrategyChange(i)
              else setLocalSelected(i)
            }}
            className="min-w-[220px] rounded-md px-2.5 py-1.5 text-[0.8rem] font-medium outline-none disabled:opacity-50"
            style={{ background: 'rgba(255,255,255,0.04)', color: theme.text.primary, border: '1px solid rgba(148,163,184,0.18)' }}
          >
            {strategies.map((s, i) => (
              <option key={s.label + i} value={i}>
                {i === recommendedIndex ? '★ ' : ''}{s.label} · {nPct(s.equity_pct, 0)} equity
              </option>
            ))}
          </select>
        </label>

        {onNFundsChange && (
          <label className="flex flex-col gap-1">
            <span className="label-xs">Total portfolio funds</span>
            <select
              aria-label="Total portfolio funds"
              disabled={generating}
              value={nFunds ?? meta?.n_funds ?? 5}
              onChange={(e) => onNFundsChange(Number(e.target.value))}
              className="rounded-md px-2.5 py-1.5 text-[0.8rem] font-medium outline-none disabled:opacity-50"
              style={{ background: 'rgba(255,255,255,0.04)', color: theme.text.primary, border: '1px solid rgba(148,163,184,0.18)' }}
            >
              {[2, 3, 4, 5, 6, 7, 8, ...(Number(nFunds) >= 1 && Number(nFunds) <= 8 ? [Number(nFunds)] : [])]
                .filter((n, i, a) => a.indexOf(n) === i)
                .sort((a, b) => a - b)
                .map((n) => (
                  <option key={n} value={n}>{n} funds</option>
                ))}
            </select>
          </label>
        )}

        {isRecommended ? (
          <Badge variant="blue" size="sm">recommended for your target</Badge>
        ) : (
          <Badge variant="amber" size="sm">alternative risk level</Badge>
        )}

        {generating && (
          <span className="inline-flex items-center gap-2 text-[0.75rem]" style={{ color: theme.accent.light }}>
            <span className="inline-block h-3 w-3 animate-spin rounded-full border-2"
              style={{ borderColor: 'rgba(123,168,208,0.25)', borderTopColor: theme.accent.light }} />
            re-running the optimiser…
          </span>
        )}
      </div>

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-[160px_minmax(0,1fr)] xl:grid-cols-[176px_minmax(0,1fr)_minmax(340px,0.95fr)] xl:items-center">
        <div className="flex justify-center sm:justify-start">
          <SleeveDonut
            size={160}
            sleeves={displaySleeves}
            centreTop={nPct(realisedEqPct, 0)}
            centreBottom="equity"
            ariaLabel={`${active.label} strategy: ${nPct(realisedEqPct, 0)} equity`}
          />
        </div>

        <div className="min-w-0">
          <div className="mb-2 flex flex-wrap gap-1.5">
            {toSlices(displaySleeves).map((s) => (
              <span key={s.key} className="inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 text-[0.65rem]"
                style={{ background: 'rgba(255,255,255,0.03)', color: theme.text.muted }}>
                <span className="h-1.5 w-1.5 rounded-full" style={{ background: s.color }} />
                {s.label} <strong style={{ color: theme.text.primary }}>{s.pct.toFixed(0)}%</strong>
              </span>
            ))}
          </div>

          <div className="rounded-lg border px-3 py-2.5 text-[0.75rem] leading-relaxed"
            style={{ borderColor: 'rgba(74,127,179,0.18)', background: 'rgba(74,127,179,0.05)', color: theme.text.muted }}>
            <span className="label-xs mb-1 block">Why this strategy</span>
            <strong style={{ color: theme.text.primary }}>{active.label}</strong> holds{' '}
            {nPct(realisedEqPct, 0)} equity across {funds.length || active.funds?.length || 0} funds,
            with {toSlices(displaySleeves).filter((s) => s.key !== 'equity').map((s) => `${s.pct.toFixed(0)}% ${s.label.toLowerCase()}`).join(' and ') || 'no defensive sleeves'}.
            {' '}The optimiser scored {meta?.n_combinations_scored ?? '—'} candidate combinations
            against your target equity and risk band; this is the variant closest to your mandate.
            {' '}The funds and weights below are the saved plan, not a frontend re-estimate.
            {targetGap >= 1 && (
              <span className="mt-1 block text-[0.65rem]" style={{ color: theme.warning?.light || '#DACB96' }}>
                Target {nPct(targetEqPct, 0)} equity · realised {nPct(realisedEqPct, 0)} after the
                per-fund floor. The saved weights are authoritative.
              </span>
            )}
          </div>

          {unavailable.length > 0 && (
            <div className="mt-2 rounded-md px-2.5 py-1.5 text-[0.65rem] leading-relaxed"
              style={{ background: 'rgba(201,180,115,0.06)', border: '1px solid rgba(201,180,115,0.20)', color: theme.text.secondary }}>
              Not available in the certified universe:{' '}
              <strong style={{ color: theme.warning?.light || '#DACB96' }}>
                {unavailable.map((u) => u.sleeve).join(', ')}
              </strong>
              {' '}— {unavailable[0].reason}. The sleeve is dropped rather than faked.
            </div>
          )}
        </div>

        <div role="group" className="min-w-0 sm:col-span-2 xl:col-span-1" aria-label="Measured diversification of the saved plan">
          <div className="flex items-start justify-between gap-2">
            <div>
              <div className="text-[0.8rem] font-semibold" style={{ color: theme.text.primary }}>Diversification</div>
              <div className="text-[0.65rem]" style={{ color: theme.text.muted }}>Measured PRS · higher means less redundancy</div>
            </div>
            <Badge size="sm" variant="default">
              {funds.length} funds · {score.n_scored ?? redundant.n_scored ?? 0} pairs scored
            </Badge>
          </div>

          <div className="mt-1 flex flex-col items-center gap-2 sm:flex-row sm:items-center">
            <DiversificationGauge score={score.score} label={score.label} size={150} />
            <div className="w-full min-w-0 flex-1">
              <MetricLine
                label="Effective bets"
                value={effectiveBets != null ? num(effectiveBets, 1) : '—'}
                hint={effectiveBets != null ? `risk-based, of ${funds.length} funds` : 'not measured'}
              />
              <MetricLine
                label="Worst pair"
                value={score.worst_prs != null ? `${num(score.worst_prs)} PRS` : '—'}
                hint="higher = more overlapping"
                tone={score.worst_prs != null && Number(score.worst_prs) >= 88 ? theme.negative.base : theme.text.primary}
              />
              <MetricLine
                label="Holdings checkable"
                value={checkable != null ? `${checkable} of ${nCoverage}` : '—'}
                hint="disclosure ≥ 50%"
              />
            </div>
          </div>

          <div className="mt-2">
            <div className="label-xs mb-1">Overlapping funds</div>
            {overlapping.length > 0 ? (
              <div className="flex flex-wrap gap-1.5">
                {overlapping.slice(0, 3).map((p) => (
                  <OverlapChip key={`${p.a}-${p.b}`} pair={p} />
                ))}
                {overlapping.length > 3 && (
                  <span className="inline-flex items-center rounded-full border border-[rgba(148,163,184,0.14)] px-2 py-0.5 text-[0.65rem]"
                    style={{ color: theme.text.muted }}>
                    +{overlapping.length - 3} more
                  </span>
                )}
              </div>
            ) : (
              <p className="text-[0.65rem]" style={{ color: theme.text.muted }}>
                No pair is above the high-similarity threshold in the measured evidence.
              </p>
            )}
          </div>

          <p className="mt-2 text-[0.65rem] leading-relaxed" style={{ color: theme.text.muted }}>
            {scoreGood ? (
              <>
                {score.meaning || 'Measured'} — PRS is coverage-aware, not a probability that two funds
                hold the same securities.
                {score.capped_by_worst_pair ? (
                  <> The headline is capped because one pair is at or above the action threshold.</>
                ) : null}
              </>
            ) : (
              <>Not measured: the selected funds do not share enough return history. This is not evidence of zero overlap.</>
            )}
          </p>
        </div>
      </div>
    </Panel>
  )
}
