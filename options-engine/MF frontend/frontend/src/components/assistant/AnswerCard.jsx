import { Info } from '../icons'
import DisclosureNote from '../DisclosureNote'
import FundResultList from './FundResultList'
import Prose from './Prose'
import { formatCrores } from '../../lib/format'

const KNOWN_FILTER_KEYS = [
  'category',
  'max_ter_percent',
  'min_cagr_3y',
  'min_cagr_5y',
  'min_aum_crores',
  'exclude_categories',
]

const SORT_LABELS = {
  composite_score: 'legacy composite score',
  tier_score: 'tier score',
  cagr_3y: '3-year return',
  cagr_5y: '5-year return',
  sharpe_3y: '3-year Sharpe',
  sortino_3y: '3-year Sortino',
  max_drawdown: 'capital preservation',
  ter_percent: 'lowest expense ratio',
  calmar: 'Calmar ratio',
}

function humanizeKey(key) {
  return String(key)
    .replace(/_/g, ' ')
    .replace(/\b\w/g, (c) => c.toUpperCase())
}

function genericValue(value) {
  if (typeof value === 'boolean') return value ? 'Yes' : 'No'
  if (typeof value === 'number') return String(value)
  return String(value)
}

function filterChips(filters) {
  const f = filters && typeof filters === 'object' ? filters : {}
  const chips = []
  if (f.category) chips.push({ key: 'category', text: `Category: ${f.category}` })
  if (f.max_ter_percent !== null && f.max_ter_percent !== undefined) {
    chips.push({ key: 'max_ter_percent', text: `TER ≤ ${f.max_ter_percent}%` })
  }
  if (f.min_cagr_3y !== null && f.min_cagr_3y !== undefined) {
    chips.push({ key: 'min_cagr_3y', text: `3Y CAGR ≥ ${f.min_cagr_3y}%` })
  }
  if (f.min_cagr_5y !== null && f.min_cagr_5y !== undefined) {
    chips.push({ key: 'min_cagr_5y', text: `5Y CAGR ≥ ${f.min_cagr_5y}%` })
  }
  if (f.min_aum_crores !== null && f.min_aum_crores !== undefined) {
    chips.push({ key: 'min_aum_crores', text: `AUM ≥ ${formatCrores(f.min_aum_crores)}` })
  }
  if (Array.isArray(f.exclude_categories) && f.exclude_categories.length > 0) {
    chips.push({ key: 'exclude_categories', text: `Excluding: ${f.exclude_categories.join(', ')}` })
  }
  Object.entries(f).forEach(([key, value]) => {
    if (KNOWN_FILTER_KEYS.includes(key)) return
    if (value === null || value === undefined || typeof value === 'object') return
    chips.push({ key, text: `${humanizeKey(key)}: ${genericValue(value)}` })
  })
  return chips
}

export default function AnswerCard({ result, onSuggestion, answerOverride, className = '' }) {
  if (!result || typeof result !== 'object') return null

  const fallbackAnswer =
    typeof result.answer === 'string' && result.answer.trim()
      ? result.answer
      : typeof result.prose === 'string' && result.prose.trim()
        ? result.prose
        : ''

  const hasOverride = answerOverride !== null && answerOverride !== undefined
  const answer = hasOverride ? answerOverride : fallbackAnswer

  const data = result.data && typeof result.data === 'object' ? result.data : null
  const funds = data && Array.isArray(data.funds) ? data.funds : []
  const filters = data && data.filters && typeof data.filters === 'object' ? data.filters : null
  const sortBy = data && typeof data.sort_by === 'string' ? data.sort_by : null
  const chips = filterChips(filters)
  const grounded = Array.isArray(result.grounded_on) ? result.grounded_on.filter(Boolean) : []
  const suggestions = Array.isArray(result.suggestions) ? result.suggestions.filter(Boolean) : []
  const isFallback = result.response_type === 'fallback'
  const hasTechnical = Boolean(filters || sortBy)

  const technical = hasTechnical
    ? JSON.stringify({ filters: filters || {}, sort_by: sortBy }, null, 2)
    : null

  return (
    <div className={`assistant-answer-card ${className}`}>
      {answer || hasOverride ? (
        <Prose text={answer} className={`assistant-answer ${isFallback ? 'assistant-answer--fallback' : ''}`} />
      ) : (
        <p className="assistant-answer assistant-answer--fallback m-0">
          I could not produce an answer for that. Try rephrasing, or ask about a category or metric.
        </p>
      )}

      {chips.length > 0 && (
        <div className="assistant-chips" aria-label="Understood filters">
          {chips.map((chip) => (
            <span key={chip.key} className="assistant-chip">
              {chip.text}
            </span>
          ))}
        </div>
      )}

      {sortBy && (
        <p className="assistant-sort m-0">Ranked by {SORT_LABELS[sortBy] || humanizeKey(sortBy)}</p>
      )}

      {data && Array.isArray(data.funds) && <FundResultList funds={funds} sortBy={sortBy} />}

      {hasTechnical && (
        <details className="assistant-technical">
          <summary>Technical details</summary>
          <pre aria-label="Raw filters and sort order">{technical}</pre>
        </details>
      )}

      {grounded.length > 0 && (
        <p className="assistant-citations m-0">
          <Info size={11} aria-hidden="true" />
          <span>Grounded on: {grounded.join(' · ')}</span>
        </p>
      )}

      {suggestions.length > 0 && (
        <div className="assistant-chips" aria-label="Suggested follow-ups">
          {suggestions.map((s) => (
            <button
              key={s}
              type="button"
              className="assistant-chip assistant-chip--action"
              onClick={() => onSuggestion?.(s)}
            >
              {s}
            </button>
          ))}
        </div>
      )}

      <DisclosureNote note={result.disclaimer || 'Informational only — not investment advice'} className="mt-3" />
    </div>
  )
}
