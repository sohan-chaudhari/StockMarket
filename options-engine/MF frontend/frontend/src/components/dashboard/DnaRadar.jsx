import { Panel } from '../ui'
import { theme } from '../../lib/theme'
import { toNum } from '../../lib/format'

const LIQUIDITY_FREEDOM = { HIGH: 0, MEDIUM: 50, LOW: 100 }
const RESILIENCE = { BUY_MORE: 100, STAY: 60, SELL_PARTIAL: 25, SELL_ALL: 0 }

function normalize(value, max) {
  const n = toNum(value)
  if (n == null || !Number.isFinite(max) || max <= 0) return null
  return Math.max(0, Math.min(1, n / max))
}

function rawNum(value, unit) {
  const n = toNum(value)
  return n == null ? '—' : `${Math.round(n)}${unit}`
}

/**
 * The six readable dimensions of the stored investor DNA, each mapped onto a
 * common 0–1 display scale. The raw stored value is kept for the legend so the
 * normalisation never hides the real figure. Unknown values are dropped, not
 * guessed.
 */
function buildAxes(dna) {
  const d = dna || {}
  const liquidityRaw = d.liquidity_need
  const resilienceRaw = d.market_volatility_reaction
  return [
    { label: 'Risk', value: normalize(d.risk_score, 100), raw: rawNum(d.risk_score, '/100') },
    { label: 'Equity', value: normalize(d.equity_comfort, 100), raw: rawNum(d.equity_comfort, '%') },
    { label: 'Horizon', value: normalize(d.investment_horizon_years, 15), raw: rawNum(d.investment_horizon_years, 'y') },
    {
      label: 'Liquidity',
      value: LIQUIDITY_FREEDOM[liquidityRaw] != null ? LIQUIDITY_FREEDOM[liquidityRaw] / 100 : null,
      raw: liquidityRaw || '—',
    },
    {
      label: 'Resilience',
      value: RESILIENCE[resilienceRaw] != null ? RESILIENCE[resilienceRaw] / 100 : null,
      raw: resilienceRaw ? resilienceRaw.replace(/_/g, ' ').toLowerCase() : '—',
    },
    { label: 'Tax band', value: normalize(d.tax_bracket, 30), raw: rawNum(d.tax_bracket, '%') },
  ].filter((a) => a.value != null)
}

function RadarPlot({ axes, size = 250 }) {
  const cx = size / 2
  const cy = size / 2 - 4
  const radius = size * 0.32
  const n = axes.length

  const pointAt = (i, frac) => {
    const angle = -Math.PI / 2 + (i * 2 * Math.PI) / n
    return { x: cx + radius * frac * Math.cos(angle), y: cy + radius * frac * Math.sin(angle) }
  }
  const polygon = (frac) =>
    axes.map((_, i) => {
      const p = pointAt(i, frac)
      return `${p.x.toFixed(1)},${p.y.toFixed(1)}`
    }).join(' ')

  const dataPoints = axes.map((a, i) => pointAt(i, a.value))
  const dataPolygon = dataPoints.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ')

  return (
    <svg width="100%" viewBox={`0 0 ${size} ${size}`} className="mx-auto block max-w-[280px]" role="img" aria-label="Investor DNA radar">
      {[0.25, 0.5, 0.75, 1].map((level) => (
        <polygon
          key={level}
          points={polygon(level)}
          fill="none"
          stroke={theme.border.whiteLow}
          strokeWidth={1}
        />
      ))}
      {axes.map((a, i) => {
        const outer = pointAt(i, 1)
        const label = pointAt(i, 1.28)
        const anchor = label.x > cx + 4 ? 'start' : label.x < cx - 4 ? 'end' : 'middle'
        return (
          <g key={a.label}>
            <line x1={cx} y1={cy} x2={outer.x} y2={outer.y} stroke={theme.border.whiteLow} strokeWidth={1} />
            <text x={label.x} y={label.y} textAnchor={anchor} dominantBaseline="middle" fontSize={9} fontWeight={600} fill={theme.text.secondary}>
              {a.label}
            </text>
            <text x={label.x} y={label.y + 11} textAnchor={anchor} dominantBaseline="middle" fontSize={8} fontFamily={theme.font.mono} fill={theme.text.muted}>
              {a.raw}
            </text>
          </g>
        )
      })}
      <polygon points={dataPolygon} fill="rgba(74,127,179,0.22)" stroke={theme.accent.light} strokeWidth={1.75} />
      {dataPoints.map((p, i) => (
        <circle key={axes[i].label} cx={p.x} cy={p.y} r={2.6} fill={theme.accent.light} />
      ))}
    </svg>
  )
}

function AxisList({ axes }) {
  return (
    <div className="flex flex-col gap-2.5">
      {axes.map((a) => (
        <div key={a.label}>
          <div className="flex items-baseline justify-between gap-2">
            <span className="text-[0.75rem] text-[#E5E7EB]">{a.label}</span>
            <span className="font-mono text-[0.75rem] font-semibold tabular-nums text-[#94A3B8]">{a.raw}</span>
          </div>
          <div className="mt-1 h-1.5 overflow-hidden rounded bg-[rgba(255,255,255,0.06)]">
            <div className="h-full rounded" style={{ width: `${Math.round(a.value * 100)}%`, background: theme.accent.base }} />
          </div>
        </div>
      ))}
    </div>
  )
}

/**
 * Investor DNA visual. Renders a radar when at least three dimensions are known
 * (plus a labelled legend with the raw values); falls back to a bar list when
 * the stored vector is too sparse. Empty DNA shows an honest empty state.
 */
export default function DnaRadar({ dna, riskScore, riskLabel }) {
  const axes = buildAxes(dna)
  const hasRisk = riskScore != null && Number.isFinite(Number(riskScore))

  return (
    <Panel
      title="Investor DNA"
      subtitle="The preference vector behind every recommendation"
      action={
        hasRisk ? (
          <span className="val-md text-[#E5E7EB]">
            {Math.round(riskScore)}
            <span className="text-[#8A9CB5]">/100</span>
            {riskLabel ? <span className="ml-1 text-[#94A3B8]">· {riskLabel}</span> : null}
          </span>
        ) : null
      }
      className="animate-fade-in"
    >
      {axes.length === 0 ? (
        <div className="flex flex-col items-center justify-center py-10 text-center">
          <p className="text-sm text-[#94A3B8]">No DNA captured yet</p>
          <p className="mt-1 text-xs text-[#8A9CB5]">Complete onboarding to build your investor DNA.</p>
        </div>
      ) : axes.length >= 3 ? (
        <>
          <RadarPlot axes={axes} />
          <div className="mt-3 grid grid-cols-2 gap-x-4 gap-y-1.5">
            {axes.map((a) => (
              <div key={a.label} className="flex items-center justify-between gap-2 text-[0.75rem]">
                <span className="truncate text-[#94A3B8]">{a.label}</span>
                <span className="font-mono tabular-nums text-[#E5E7EB]">{a.raw}</span>
              </div>
            ))}
          </div>
        </>
      ) : (
        <AxisList axes={axes} />
      )}
      <p className="mt-4 text-[10px] leading-relaxed text-[#8A9CB5]">
        Radar axes are normalised to a common scale for shape; the raw stored values are shown beside each factor.
      </p>
    </Panel>
  )
}
