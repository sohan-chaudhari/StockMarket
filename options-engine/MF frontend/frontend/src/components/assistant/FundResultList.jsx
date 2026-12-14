import { Link } from 'react-router-dom'
import { formatNum, formatPct } from '../../lib/format'

function scoreVariant(score) {
  if (score === null || score === undefined || !Number.isFinite(Number(score))) return 'badge-default'
  const s = Number(score)
  if (s >= 75) return 'badge-green'
  if (s >= 50) return 'badge-blue'
  if (s >= 30) return 'badge-amber'
  return 'badge-red'
}

function scoreText(score) {
  const s = Number(score)
  return Number.isFinite(s) ? formatNum(s, 1) : '—'
}

/** Certified tier -> badge class. */
function tierBadge(t) {
  if (t === 'Top') return 'badge-green'
  if (t === 'Good') return 'badge-blue'
  if (t === 'Weak') return 'badge-red'
  return 'badge-default'
}

/** The metric the list is ranked by, so the row reflects the ranking. */
function primaryMetric(sortBy) {
  switch (sortBy) {
    case 'cagr_1y':
      return { label: '1Y', key: 'cagr_1y_pct', kind: 'pct' }
    case 'cagr_5y':
      return { label: '5Y', key: 'cagr_5y_pct', kind: 'pct' }
    case 'sharpe_3y':
      return { label: 'Sharpe', key: 'sharpe_3y', kind: 'num' }
    case 'sortino_3y':
      return { label: 'Sortino', key: 'sortino_3y', kind: 'num' }
    case 'max_drawdown':
      return { label: 'Max DD', key: 'max_drawdown_pct', kind: 'pct' }
    case 'ter_percent':
      return { label: 'TER', key: 'ter_percent', kind: 'ter' }
    default:
      return { label: '3Y', key: 'cagr_3y_pct', kind: 'pct' }
  }
}

function statValue(fund, key, kind) {
  const v = fund[key]
  if (kind === 'ter') return v === null || v === undefined ? '—' : `${formatNum(v, 2)}%`
  if (kind === 'num') return formatNum(v, 2)
  return formatPct(v)
}

export default function FundResultList({ funds = [], sortBy }) {
  const rows = Array.isArray(funds) ? funds.filter(Boolean) : []
  const primary = primaryMetric(sortBy)

  if (rows.length === 0) {
    return (
      <p className="assistant-empty-note m-0">
        No funds matched these filters in the current universe. Try relaxing a criterion.
      </p>
    )
  }

  return (
    <ul className="assistant-fund-list">
      {rows.map((fund, i) => {
        const code = fund.scheme_code
        const to = code !== null && code !== undefined ? `/funds/${code}` : '#'
        const stats = [{ label: primary.label, value: statValue(fund, primary.key, primary.kind) }]
        if (primary.key !== 'sharpe_3y') stats.push({ label: 'Sharpe', value: formatNum(fund.sharpe_3y, 2) })
        if (primary.key !== 'ter_percent') {
          stats.push({
            label: 'TER',
            value: fund.ter_percent === null || fund.ter_percent === undefined ? '—' : `${formatNum(fund.ter_percent, 2)}%`,
          })
        }
        return (
          <li key={code ?? `${fund.scheme_name ?? 'fund'}-${i}`}>
            <Link to={to} className="assistant-fund-row">
              <span className="assistant-fund-main">
                <span className="assistant-fund-name">{fund.scheme_name || `Fund ${code}`}</span>
                <span className="assistant-fund-meta">{fund.sebi_category || 'Category unavailable'}</span>
              </span>
              <span className="assistant-fund-stats">
                {stats.map((s) => (
                  <span key={s.label} className="assistant-fund-stat">
                    <span className="assistant-fund-stat-label">{s.label}</span>
                    <span className="assistant-fund-stat-val">{s.value}</span>
                  </span>
                ))}
                {(fund.tier_display || fund.tier) ? (
                  <span className={`badge ${tierBadge(fund.tier_display || fund.tier)}`} title="Certified quality tier">
                    {fund.tier_display || fund.tier}
                  </span>
                ) : (
                  <span className={`badge ${scoreVariant(fund.composite_score)}`} title="Legacy composite score — retired, not a quality claim">
                    {scoreText(fund.composite_score)}
                  </span>
                )}
              </span>
            </Link>
          </li>
        )
      })}
    </ul>
  )
}
