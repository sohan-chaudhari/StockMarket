import { useQuery } from '@tanstack/react-query'
import { getCompareVerdict } from '../../api/funds'
import Prose from '../assistant/Prose'
import Skeleton from '../ui/Skeleton'
import { theme } from '../../lib/theme'

/**
 * CompareVerdict — a grounded, AI-phrased verdict for the compared funds.
 *
 * Hard rules (enforced server-side and surfaced here):
 *  • the model **phrases only** — every number in the narrative must already
 *    exist in the comparison payload (the backend rejects a narrative that
 *    introduces a figure and falls back to a deterministic template);
 *  • takeaways and the coverage line are template-built from the payload;
 *  • the card states its source (AI-phrased vs deterministic), the coverage, and
 *    a plain-language caveat, and offers a regenerate action.
 */

function SourceBadge({ source }) {
  const isLlm = source === 'llm'
  return (
    <span
      className="rounded px-1.5 py-0.5 text-[0.6rem] font-semibold uppercase tracking-wide"
      style={{
        background: isLlm ? theme.accent.bgSoft : 'rgba(148,163,184,0.1)',
        color: isLlm ? theme.accent.light : theme.text.muted,
      }}
      title={isLlm ? 'Phrased by the model from the grounded comparison facts' : 'Built deterministically from the comparison facts'}
    >
      {isLlm ? 'AI-phrased · grounded' : 'Deterministic'}
    </span>
  )
}

export default function CompareVerdict({ schemeCodes = [] }) {
  const key = schemeCodes.join(',')

  /* Cached by the exact set of codes. This re-ran on every mount of the compare page, and the
     verdict for a given pair of funds does not change while someone is looking at it. */
  const verdictQuery = useQuery({
    queryKey: ['compare-verdict', key],
    enabled: Boolean(key) && key.split(',').length >= 2,
    staleTime: 10 * 60 * 1000,
    queryFn: async () => (await getCompareVerdict(key.split(','))).data,
  })

  const state = {
    loading: verdictQuery.isFetching,
    data: verdictQuery.data ?? null,
    error: verdictQuery.error
      ? (verdictQuery.error?.response?.data?.error || 'Verdict unavailable.')
      : '',
  }

  if (!key) return null

  if (state.loading && !state.data) {
    return (
      <div className="mb-3 rounded-lg border border-[rgba(148,163,184,0.1)] p-4" aria-busy="true">
        <Skeleton lines={3} />
      </div>
    )
  }

  if (state.error) {
    return (
      <div className="mb-3 rounded-lg border border-[rgba(148,163,184,0.1)] p-4">
        <div className="text-[0.65rem] font-semibold uppercase tracking-wide text-[#8A9CB5]">AI verdict</div>
        <p className="mt-1 text-[0.8rem] text-[#94A3B8]">{state.error} The comparison below is unaffected.</p>
        <button type="button" className="mt-2 text-[0.75rem] text-[#7BA8D0] hover:text-[#AEC0D8]" onClick={() => verdictQuery.refetch()}>Retry</button>
      </div>
    )
  }

  if (!state.data) return null
  const { verdict, takeaways = [], coverage = {}, source, grounded_on: grounded = [] } = state.data

  return (
    <div
      className="mb-3 rounded-lg border p-4"
      style={{ borderColor: 'rgba(148,163,184,0.12)', background: 'linear-gradient(135deg, rgba(74,127,179,0.08), rgba(143,166,196,0.04))' }}
    >
      <div className="mb-1.5 flex flex-wrap items-center gap-2">
        <span className="text-[0.65rem] font-semibold uppercase tracking-wide text-[#8A9CB5]">AI verdict</span>
        <SourceBadge source={source} />
        <button
          type="button"
          onClick={() => verdictQuery.refetch()}
          className="ml-auto text-[0.65rem] text-[#7BA8D0] hover:text-[#AEC0D8]"
          aria-label="Regenerate verdict"
        >
          Regenerate
        </button>
      </div>

      <Prose text={verdict} className="text-[0.85rem] leading-relaxed text-[#E5E7EB]" />

      {takeaways.length > 0 && (
        <ul className="mt-2.5 space-y-1">
          {takeaways.map((t) => (
            <li key={t.label} className="flex items-baseline gap-2 text-[0.75rem]">
              <span className="shrink-0 text-[#8A9CB5]">{t.label}</span>
              <span className="text-[#CBD2DC]">{t.text}</span>
            </li>
          ))}
        </ul>
      )}

      <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1 text-[0.65rem] text-[#8A9CB5]">
        <span>
          Coverage: {coverage.metrics_used ?? '—'} of {coverage.metrics_total ?? '—'} metrics
          {coverage.n_peers ? ` · ${coverage.n_peers} peers` : ''}
          {coverage.plan_type ? ` · ${coverage.plan_type} plan` : ''}
          {coverage.as_of ? ` · as of ${coverage.as_of}` : ''}
        </span>
        {grounded.length > 0 && <span>Grounded on: {grounded.join(' · ')}</span>}
      </div>

      <p className="mt-1.5 text-[0.65rem] text-[#8A9CB5]">
        Informational only — not investment advice. AI phrasing of the figures above; check the panels below.
      </p>
    </div>
  )
}
