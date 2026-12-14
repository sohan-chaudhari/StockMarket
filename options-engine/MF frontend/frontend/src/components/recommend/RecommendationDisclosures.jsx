import { Link } from 'react-router-dom'
import { Panel } from '../ui'
import { theme } from '../../lib/theme'

/**
 * The compact, investor-facing disclosure block.
 *
 * The old "Action Plan & Assumptions" panel repeated planning metrics and model
 * versions. This keeps the legally/financially necessary qualifications and the
 * traceability identifiers without turning the page into an audit worksheet.
 */
export default function RecommendationDisclosures({ allocation, session, funds = [] }) {
  const versions = session?.model_versions || {}
  const versionText = Object.entries(versions)
    .filter(([, v]) => v)
    .map(([k, v]) => `${k} ${v}`)
    .join(' · ')

  return (
    <Panel
      title="Methodology & disclosures"
      subtitle="What these numbers mean — and what they do not claim"
      className="animate-fade-in"
    >
      <div className="space-y-2 text-[0.75rem] leading-relaxed" style={{ color: theme.text.secondary }}>
        <p>
          The quality tier is a <strong style={{ color: theme.text.primary }}>category-relative
          risk/quality screen</strong>, not a forecast and not a SEBI rating. The Portfolio
          Redundancy Score (PRS) is a coverage-aware redundancy measure, not a probability that
          two funds hold the same securities.
        </p>
        <p>
          Historical growth is realised from stored NAV and index closes; projections are
          Monte-Carlo estimates under the stated return/volatility assumptions and are not
          forecasts. Missing data is shown as unavailable, never as zero.
        </p>
        <p>
          This is not financial advice. Mutual Fund investments are subject to market risks; read
          all scheme-related documents carefully.
        </p>
      </div>

      <dl className="mt-3 grid grid-cols-1 gap-x-6 gap-y-1 border-t border-[rgba(148,163,184,0.08)] pt-3 sm:grid-cols-2">
        <div className="flex justify-between gap-3 border-b border-[rgba(148,163,184,0.06)] py-1">
          <dt className="text-[0.7rem]" style={{ color: theme.text.muted }}>Snapshot</dt>
          <dd className="text-right text-[0.7rem]" style={{ color: theme.text.primary }}>{session?.quality?.tier_as_of || '—'}</dd>
        </div>
        <div className="flex justify-between gap-3 border-b border-[rgba(148,163,184,0.06)] py-1">
          <dt className="text-[0.7rem]" style={{ color: theme.text.muted }}>Portfolio</dt>
          <dd className="text-right text-[0.7rem]" style={{ color: theme.text.primary }}>
            {funds.length} funds · {allocation?.policy?.sleeves?.filter((s) => s.realised > 0).length ?? '—'} sleeves
          </dd>
        </div>
        <div className="flex justify-between gap-3 border-b border-[rgba(148,163,184,0.06)] py-1 sm:col-span-2">
          <dt className="text-[0.7rem]" style={{ color: theme.text.muted }}>Model versions</dt>
          <dd className="text-right text-[0.7rem]" style={{ color: theme.text.primary }}>{versionText || '—'}</dd>
        </div>
        <div className="flex justify-between gap-3 py-1 sm:col-span-2">
          <dt className="text-[0.7rem]" style={{ color: theme.text.muted }}>Session</dt>
          <dd className="text-right text-[0.7rem]" style={{ color: theme.text.primary }}>
            {session?.session_id ? `#${session.session_id}` : '—'}
            {session?.inputs_hash ? ` · ${session.inputs_hash.slice(0, 12)}` : ''}
          </dd>
        </div>
      </dl>

      <p className="mt-3 text-[0.7rem]">
        <Link to="/methodology" className="text-[#7BA8D0] hover:text-[#AEC0D8]">
          Read the full methodology and data limitations →
        </Link>
      </p>
    </Panel>
  )
}
