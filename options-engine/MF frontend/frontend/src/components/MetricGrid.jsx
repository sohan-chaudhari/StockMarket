import MetricValue from './MetricValue'
import { MetricBar } from './analytics/_shared'
import { theme } from '../lib/theme'

const METRIC_META = {
  cagr_3y:            { label: '3Y CAGR' },
  cagr_5y:            { label: '5Y CAGR' },
  rolling_consistency:{ label: 'Consistency' },
  alpha_3y:           { label: '3Y Alpha' },
  information_ratio:  { label: 'Info Ratio' },
  sharpe_3y:          { label: '3Y Sharpe' },
  sortino_3y:         { label: '3Y Sortino' },
  calmar:             { label: 'Calmar' },
  max_drawdown:       { label: 'Max Drawdown', negative: true },
  ulcer_index:        { label: 'Ulcer Index', negative: true },
  volatility_3y:      { label: '3Y Volatility', negative: true },
  top10_concentration:{ label: 'Top-10 Conc.', negative: true },
  ter_percent:        { label: 'TER', negative: true },
}

function pctColor(pct) {
  if (pct === null || pct === undefined) return theme.text.muted
  if (pct >= 75) return theme.positive.base
  if (pct >= 40) return theme.warning.base
  return theme.negative.base
}

export default function MetricGrid({ metrics, percentiles, provenance }) {
  return (
    <div className="grid grid-cols-1 gap-x-8 gap-y-0.5 md:grid-cols-2">
      {Object.entries(METRIC_META).map(([key, meta]) => {
        const raw = metrics?.[key]
        const pct = percentiles?.[key]
        const hasPct = pct !== null && pct !== undefined
        return (
          <div
            key={key}
            className="border-b border-[rgba(255,255,255,0.03)] py-2"
          >
            <div className="flex items-center justify-between gap-3 text-[0.8rem]">
              <span className="text-[#8A9CB5]">{meta.label}</span>
              <div className="flex items-center gap-2">
                <span className="val-md" style={{ color: meta.negative ? theme.text.secondary : theme.text.primary }}>
                  <MetricValue value={raw} metric={key} provenance={provenance?.[key]} />
                </span>
                {hasPct && (
                  <span
                    className="font-mono text-[0.7rem] font-bold"
                    style={{ color: pctColor(pct) }}
                    title="Percentile within category"
                  >
                    {pct.toFixed(0)}p
                  </span>
                )}
              </div>
            </div>
            {hasPct && (
              <div className="mt-1.5">
                <MetricBar value={pct} color={pctColor(pct)} height={3} />
              </div>
            )}
          </div>
        )
      })}
    </div>
  )
}
