import { Panel, Badge } from '../ui'
import { theme } from '../../lib/theme'
import { toNum } from '../../lib/format'

const LIQUIDITY_FREEDOM = { HIGH: 0, MEDIUM: 0.5, LOW: 1 }
const RESILIENCE = { BUY_MORE: 1, STAY: 0.6, SELL_PARTIAL: 0.25, SELL: 0.1, SELL_ALL: 0 }

function normalize(value, maxScale) {
  const n = toNum(value)
  if (n == null || !Number.isFinite(maxScale) || maxScale <= 0) return null
  return Math.max(0, Math.min(1, n / maxScale))
}

function rawText(value, unit) {
  const n = toNum(value)
  return n == null ? '—' : `${Math.round(n)}${unit}`
}

/**
 * The readable dimensions of the *stored* investor DNA, each mapped onto a
 * shared 0–1 display scale. The raw stored value is kept in `raw` so the
 * normalisation never hides the real figure; unknown values are dropped.
 */
function buildAxes(dna) {
  const d = dna || {}
  const liquidityRaw = d.liquidity_need
  const resilienceRaw = d.market_volatility_reaction
  return [
    { label: 'Risk', value: normalize(d.risk_score, 100), raw: rawText(d.risk_score, '/100') },
    { label: 'Equity', value: normalize(d.equity_comfort, 100), raw: rawText(d.equity_comfort, '%') },
    { label: 'Horizon', value: normalize(d.investment_horizon_years, 15), raw: rawText(d.investment_horizon_years, 'y') },
    {
      label: 'Liquidity',
      value: LIQUIDITY_FREEDOM[liquidityRaw] != null ? LIQUIDITY_FREEDOM[liquidityRaw] : null,
      raw: liquidityRaw || '—',
    },
    {
      label: 'Resilience',
      value: RESILIENCE[resilienceRaw] != null ? RESILIENCE[resilienceRaw] : null,
      raw: resilienceRaw ? resilienceRaw.replace(/_/g, ' ').toLowerCase() : '—',
    },
    { label: 'Tax band', value: normalize(d.tax_bracket, 30), raw: rawText(d.tax_bracket, '%') },
  ].filter((a) => a.value != null)
}

function RadarPlot({ axes, size = 240 }) {
  const cx = size / 2
  const cy = size / 2 - 2
  const radius = size * 0.32
  const n = axes.length

  const pointAt = (i, frac) => {
    const angle = -Math.PI / 2 + (i * 2 * Math.PI) / n
    return { x: cx + radius * frac * Math.cos(angle), y: cy + radius * frac * Math.sin(angle) }
  }
  const ring = (frac) =>
    axes
      .map((_, i) => {
        const p = pointAt(i, frac)
        return `${p.x.toFixed(1)},${p.y.toFixed(1)}`
      })
      .join(' ')

  const dataPoints = axes.map((a, i) => pointAt(i, a.value))
  const dataPolygon = dataPoints.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ')

  return (
    <svg
      width="100%"
      viewBox={`0 0 ${size} ${size}`}
      className="mx-auto block max-w-[280px]"
      role="img"
      aria-label="Investor DNA radar"
    >
      {[0.25, 0.5, 0.75, 1].map((level) => (
        <polygon key={level} points={ring(level)} fill="none" stroke={theme.border.whiteLow} strokeWidth={1} />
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

function AxisBars({ axes }) {
  return (
    <div className="flex flex-col gap-3">
      {axes.map((a) => (
        <div key={a.label}>
          <div className="flex items-baseline justify-between gap-2">
            <span className="text-[0.8rem] text-[#E5E7EB]">{a.label}</span>
            <span className="font-mono text-[0.75rem] font-semibold tabular-nums text-[#94A3B8]">{a.raw}</span>
          </div>
          <div className="mt-1 h-1.5 overflow-hidden rounded bg-[rgba(255,255,255,0.06)]">
            <div
              className="h-full rounded transition-all"
              style={{ width: `${Math.round(a.value * 100)}%`, background: theme.accent.base }}
            />
          </div>
        </div>
      ))}
    </div>
  )
}

/**
 * The stored Investor DNA visual. A radar is drawn only when at least three
 * dimensions are known; sparse data falls back to labelled bars and empty data
 * shows an honest empty state — nothing is fabricated.
 */
export default function InvestorDna({ dna, riskScore }) {
  const axes = buildAxes(dna)
  const risk = toNum(riskScore)

  return (
    <Panel
      title="Investor DNA"
      subtitle="The preference vector behind every recommendation"
      action={
        axes.length > 0 ? (
          <Badge variant="blue" size="sm">
            {axes.length} dimensions
          </Badge>
        ) : null
      }
      className="animate-fade-in"
    >
      <div
        className="mb-4 flex items-center justify-between gap-4 rounded-lg border px-4 py-3"
        style={{ borderColor: theme.accent.border, background: theme.accent.bgSoft }}
      >
        <div>
          <div className="label-md">Stored risk score</div>
          <div className="val-lg mt-0.5" style={{ color: theme.accent.light }}>
            {risk != null ? risk : '—'}
            <span className="text-[0.7rem] text-[#8A9CB5]">/100</span>
          </div>
        </div>
        <p className="max-w-[220px] text-right text-[10px] leading-relaxed text-[#8A9CB5]">
          Stored from your questionnaire — never re-estimated on this screen.
        </p>
      </div>

      {axes.length === 0 ? (
        <div className="flex flex-col items-center justify-center py-8 text-center">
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
        <AxisBars axes={axes} />
      )}

      <p className="mt-4 text-[10px] leading-relaxed text-[#8A9CB5]">
        Radar axes are normalised to a common scale for shape; raw stored values are shown beside each factor.
      </p>
    </Panel>
  )
}
