import DataUnavailable from './DataUnavailable'

const METRIC_FORMATS = {
  cagr_3y: { pct: true, d: 2 },
  cagr_5y: { pct: true, d: 2 },
  rolling_consistency: { pct: true, d: 1 },
  alpha_3y: { pct: true, d: 2 },
  volatility_3y: { pct: true, d: 2 },
  max_drawdown: { pct: true, d: 2 },
  ulcer_index: { d: 2, pct: false, suffix: '%' },
  information_ratio: { d: 3 },
  sharpe_3y: { d: 3 },
  sortino_3y: { d: 3 },
  calmar: { d: 3 },
  top10_concentration: { d: 1, pct: false, suffix: '%' },
  ter_percent: { d: 2, pct: false, suffix: '%' },
}

function defaultFormat(value, metric) {
  const spec = METRIC_FORMATS[metric]
  if (!spec) {
    return Number.isFinite(value)
      ? value.toLocaleString('en-IN', { maximumFractionDigits: 4 })
      : String(value)
  }
  if (spec.pct) return `${(value * 100).toFixed(spec.d)}%`
  return `${value.toFixed(spec.d)}${spec.suffix || ''}`
}

function isMissing(value) {
  if (value === null || value === undefined) return true
  if (typeof value === 'number') return !Number.isFinite(value)
  if (typeof value === 'string' && value.trim() === '') return true
  return false
}

function buildLabel(metric, text, asOf, source) {
  const parts = [`${metric || 'Metric'}: ${text}`]
  if (asOf) parts.push(`as of ${asOf}`)
  if (source) parts.push(`source: ${source}`)
  parts.push('Definition: /methodology')
  return parts.join(' · ')
}

/**
 * Renders a metric value and exposes its provenance envelope
 * `{ value, as_of_date, source, unavailable_reason }` via `title` + `aria-label`,
 * linking to /methodology for the definition. A missing value routes through
 * `DataUnavailable`; a genuine 0 is preserved. Nothing is ever fabricated.
 */
export default function MetricValue({ value, metric, provenance, format, className }) {
  const reason = provenance?.unavailable_reason || provenance?.reason || 'NOT_REPORTED'
  const asOf = provenance?.as_of_date ?? provenance?.asOf ?? provenance?.as_of
  const source = provenance?.source

  if (isMissing(value)) {
    return <DataUnavailable reason={reason} asOf={asOf} source={source} value={value} className={className} />
  }

  if (typeof value !== 'number' && typeof value !== 'string') {
    return <DataUnavailable reason={reason} asOf={asOf} source={source} value={value} className={className} />
  }

  const num = typeof value === 'number' ? value : Number(value)
  if (!Number.isFinite(num)) {
    return <DataUnavailable reason={reason} asOf={asOf} source={source} value={value} className={className} />
  }

  const text = format ? format(num) : defaultFormat(num, metric)
  const label = buildLabel(metric, text, asOf, source)

  return (
    <a
      href="/methodology"
      className={className}
      title={label}
      aria-label={label}
      data-metric={metric || ''}
      data-value={text}
      data-as-of-date={asOf || ''}
      data-source={source || ''}
      data-unavailable-reason=""
      style={{ fontFamily: 'var(--font-mono)', color: 'inherit', textDecoration: 'none' }}
    >
      {text}
    </a>
  )
}
