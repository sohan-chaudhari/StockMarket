import { useEffect, useRef, useState } from 'react'
import { useParams, useNavigate } from 'react-router-dom'
import { getLatestRecommendation, getRecommendationSession, generateRecommendations, getGrowthComparison, generateExplanations, applyScreen } from '../api/recommendations'
import Layout from '../components/Layout'
import { Panel, Button, Badge, EmptyState, PageHeader } from '../components/ui'
import PageSkeleton from '../components/ui/PageSkeleton'
import userMessage from '../lib/apiError'
import ConfirmDialog from '../components/profile/ConfirmDialog'
import QueryExplorer from '../components/recommend/v2/QueryExplorer'
import AllocationStrategies from '../components/recommend/AllocationStrategies'
import RecommendedFundsTable from '../components/recommend/RecommendedFundsTable'
import GrowthComparison from '../components/recommend/GrowthComparison'
import {
  RiskContributionBars, HedgeDumbbell,
} from '../components/recommend/PortfolioVisuals'
import { theme } from '../lib/theme'
import { setRecommendContext, clearRecommendContext } from '../lib/recommendContext'

// P6 rollout flag: `VITE_RECO_UI_V2=off` returns the page to the pre-query layout
// without a deploy. On by default.
const RECO_UI_V2 = String(import.meta.env.VITE_RECO_UI_V2 ?? 'on').toLowerCase() !== 'off'

const STATUS_VARIANT = {
  COMPLETED: 'green',
  PROCESSING: 'amber',
  PENDING: 'blue',
  FAILED: 'red',
}

function StatusBadge({ status }) {
  return <Badge variant={STATUS_VARIANT[status] || 'default'}>{status}</Badge>
}

function MetaChip({ label, value, tone }) {
  return (
    <span
      className="inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[0.7rem]"
      style={{
        borderColor: 'rgba(148,163,184,0.14)',
        background: 'rgba(255,255,255,0.02)',
        color: theme.text.muted,
      }}
    >
      <span>{label}</span>
      <strong style={{ color: tone || theme.text.primary }}>{value}</strong>
    </span>
  )
}

function ModeToggle({ mode, onChange }) {
  return (
    <div
      className="reco-no-print inline-flex rounded-lg border p-0.5"
      role="group"
      aria-label="Recommendation view"
      style={{ borderColor: 'rgba(148,163,184,0.16)', background: 'rgba(255,255,255,0.02)' }}
    >
      {[
        ['plan', 'Plan'],
        ['explore', 'Explore'],
      ].map(([key, label]) => {
        const on = mode === key
        return (
          <button
            key={key}
            type="button"
            aria-pressed={on}
            onClick={() => onChange(key)}
            className="rounded-md px-3 py-1 text-[0.7rem] font-semibold transition-colors"
            style={{
              background: on ? 'rgba(74,127,179,0.16)' : 'transparent',
              color: on ? '#7BA8D0' : '#94A3B8',
            }}
          >
            {label}
          </button>
        )
      })}
    </div>
  )
}

export default function Recommendations() {
  const { sessionId } = useParams()
  const navigate = useNavigate()
  const [session, setSession] = useState(null)
  const [loading, setLoading] = useState(true)
  const [generating, setGenerating] = useState(false)
  const [applyingScreen, setApplyingScreen] = useState(false)
  const [error, setError] = useState('')
  const [mode, setMode] = useState('plan')
  const [nFunds, setNFunds] = useState(5)
  const [strategyIndex, setStrategyIndex] = useState(null)
  const [growth, setGrowth] = useState(null)
  // UX-016: monotonic run sequence — only the newest generate may write its result.
  const genSeq = useRef(0)
  // UX-003: risk-level change awaits confirmation before it rebuilds the plan.
  const [confirmStrategy, setConfirmStrategy] = useState(null)

  // Realised ₹10,000 comparison — only meaningful once weights exist.
  useEffect(() => {
    const sid = session?.session_id
    if (!sid || !session?.allocation?.weights) {
      setGrowth(null)
      return
    }
    let cancelled = false
    getGrowthComparison(sid)
      .then((r) => { if (!cancelled) setGrowth(r.data) })
      .catch(() => { if (!cancelled) setGrowth(null) })
    return () => { cancelled = true }
  }, [session])

  // Narrations are fetched AFTER the plan renders: they must never gate it.
  useEffect(() => {
    const sid = session?.session_id
    const missing = (session?.funds || []).some((f) => !f.explanation_text)
    if (!sid || !missing) return
    let cancelled = false
    generateExplanations(sid)
      .then((r) => {
        if (cancelled) return
        const map = r.data?.explanations || {}
        if (!Object.keys(map).length) return
        setSession((prev) => prev && ({
          ...prev,
          funds: (prev.funds || []).map((f) => (
            f.explanation_text ? f : { ...f, explanation_text: map[String(f.scheme_id)] || f.explanation_text }
          )),
        }))
      })
      .catch(() => {})
    return () => { cancelled = true }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session?.session_id])

  // Publish a POINTER (not the numbers) so the assistant can answer about this
  // plan; the backend resolves the facts for the authenticated user.
  useEffect(() => {
    const sid = session?.session_id
    if (!sid) {
      clearRecommendContext()
      return
    }
    setRecommendContext({
      sessionId: sid,
      nFunds,
      strategyIndex: strategyIndex ?? session?.allocation?.strategy_index ?? null,
      questions: [
        'Why this allocation?',
        'How is my portfolio hedged?',
        'Is this equity share right for me?',
        'How would this have performed over the last 5 years?',
      ],
    })
    return () => clearRecommendContext()
  }, [session, nFunds, strategyIndex])

  useEffect(() => {
    const fetch = sessionId ? () => getRecommendationSession(sessionId) : getLatestRecommendation
    setLoading(true)
    fetch()
      .then((r) => {
        setSession(r.data)
        const idx = r.data?.allocation?.strategy_index
        setStrategyIndex(typeof idx === 'number' ? idx : null)
        if (r.data?.funds?.length) setNFunds(r.data.funds.length)
      })
      .catch((err) => {
        if (err.response?.status === 404) setSession(null)
        else setError(userMessage(err, 'Failed to load recommendations.'))
      })
      .finally(() => setLoading(false))
  }, [sessionId])

  const sessionIdInUrl = session?.session_id ?? session?.id
  useEffect(() => {
    if (!sessionIdInUrl) return
    if (String(sessionIdInUrl) === String(sessionId || '')) return
    navigate(`/recommendations/${sessionIdInUrl}`, { replace: true })
  }, [sessionIdInUrl, sessionId, navigate])

  const handleGenerate = async (diversification = nFunds, strategy = strategyIndex) => {
    const seq = ++genSeq.current
    setGenerating(true)
    setError('')
    try {
      const payload = { diversification }
      if (strategy !== null && strategy !== undefined) payload.strategy = strategy
      const { data } = await generateRecommendations(payload)
      if (seq !== genSeq.current) return
      setSession(data)
      const idx = data?.allocation?.strategy_index
      setStrategyIndex(typeof idx === 'number' ? idx : null)
      if (data?.funds?.length) setNFunds(data.funds.length)
    } catch (err) {
      if (seq !== genSeq.current) return
      setError(userMessage(err, 'Failed to generate recommendations. Ensure your investor profile is complete.'))
    } finally {
      if (seq === genSeq.current) setGenerating(false)
    }
  }

  const handleApplyScreen = async (spec) => {
    setApplyingScreen(true)
    setError('')
    try {
      const { data } = await applyScreen(spec)
      setSession(data)
      const idx = data?.allocation?.strategy_index
      setStrategyIndex(typeof idx === 'number' ? idx : null)
      if (data?.funds?.length) setNFunds(data.funds.length)
      setMode('plan')
    } catch (err) {
      setError(userMessage(err, 'Could not build a plan from this screen.'))
    } finally {
      setApplyingScreen(false)
    }
  }

  const handleDiversificationChange = (n) => {
    if (generating) return
    setNFunds(n)
    handleGenerate(n, null)      // a new fund count → let the optimiser re-pick
  }

  const handleStrategyChange = (i) => {
    if (generating || i === strategyIndex) return
    setConfirmStrategy(i)
  }

  const applyStrategyChange = () => {
    const i = confirmStrategy
    setConfirmStrategy(null)
    if (i === null || i === undefined) return
    setStrategyIndex(i)
    handleGenerate(nFunds, i)    // promote that risk level to the plan
  }

  const funds = session?.funds || []
  const allocation = session?.allocation

  if (loading) {
    return <PageSkeleton label="Loading recommendations…" lines={6} />
  }

  return (
    <Layout>
      <div className="reco-print">
        <PageHeader
          title={RECO_UI_V2 ? (mode === 'plan' ? 'My plan' : 'Explore') : 'Recommendations'}
          subtitle={RECO_UI_V2 && mode === 'explore'
            ? 'Build a screen over the certified universe. A screen is exploratory; it is not your saved plan.'
            : undefined}
          actions={(
            <span className="reco-no-print flex flex-wrap items-center justify-end gap-2">
              {mode === 'plan' && (
                <Button variant="ghost" size="sm" onClick={() => window.print()} title="Print or save as PDF">
                  Print
                </Button>
              )}
              {mode === 'plan' && (
                <Button variant="primary" onClick={() => handleGenerate()} disabled={generating} className="shrink-0">
                  {generating ? 'Generating…' : 'Regenerate plan'}
                </Button>
              )}
            </span>
          )}
        >
          {session && (
            <div className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1.5 text-[0.7rem]" style={{ color: '#8A9CB5' }}>
              <StatusBadge status={session.status} />
              <Badge size="sm" variant={session.personalized === false ? 'amber' : session.personalized === true ? 'blue' : 'default'}>
                {session.personalized === false
                  ? 'Quality screen — not personalised'
                  : session.personalized === true ? 'Personalised plan' : 'Saved plan'}
              </Badge>
              {session.quality?.tier_as_of && <Badge size="sm" variant="default">as of {session.quality.tier_as_of}</Badge>}
              {session.quality?.is_stale && <Badge size="sm" variant="amber">tier stale · {session.quality.stale_days}d</Badge>}
              <span className="hidden md:inline">
                Generated {new Date(session.created_at).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' })}
              </span>
              {session.scoring_engine_version && <span className="val-sm">{session.scoring_engine_version}</span>}
              {session.investor_dna_snapshot && mode === 'plan' && (
                <>
                  <span className="mx-0.5 hidden h-3 w-px sm:inline-block" style={{ background: 'rgba(148,163,184,0.22)' }} />
                  <MetaChip label="Goal" value={session.investor_dna_snapshot.primary_goal || '—'} />
                  <MetaChip label="Horizon" value={`${session.investor_dna_snapshot.investment_horizon_years ?? '—'}y`} />
                  <MetaChip label="Risk" value={session.investor_dna_snapshot.risk_score ?? '—'} />
                  <MetaChip label="Equity comfort" value={`${session.investor_dna_snapshot.equity_comfort ?? '—'}%`} />
                  {Array.isArray(session.investor_dna_snapshot.exclude_sectors) && session.investor_dna_snapshot.exclude_sectors.length > 0 && (
                    <MetaChip label="Excluded" value={session.investor_dna_snapshot.exclude_sectors.join(', ')} tone={theme.warning.light} />
                  )}
                </>
              )}
            </div>
          )}
        </PageHeader>

        {RECO_UI_V2 && (
          <div className="reco-no-print mb-4">
            <ModeToggle mode={mode} onChange={setMode} />
          </div>
        )}

        {error && (
          <div
            role="alert"
            className="mb-4 px-4 py-3 bg-[rgba(232,145,145,0.08)] border border-[rgba(232,145,145,0.25)] rounded-lg text-[0.8rem] text-[#E89191]"
          >
            {error}
          </div>
        )}

        <ConfirmDialog
          open={confirmStrategy !== null}
          title="Change risk level?"
          message="This rebuilds your plan at the new risk level."
          effect="The optimiser re-runs and your current allocation and fund picks are replaced."
          confirmLabel="Rebuild plan"
          busy={generating}
          onCancel={() => setConfirmStrategy(null)}
          onConfirm={applyStrategyChange}
        />

        {mode === 'plan' && !loading && !session && (
          <Panel className="animate-fade-in py-4">
            <EmptyState
              title="No recommendations yet"
              reason="Complete your investor profile and generate to see personalised, quantitative fund picks."
            />
            <div className="flex gap-3 justify-center">
              <Button variant="primary" size="md" onClick={() => navigate('/onboarding')}>
                Set up profile
              </Button>
              <Button variant="ghost" size="md" onClick={() => handleGenerate()} disabled={generating}>
                {generating ? 'Generating…' : 'Generate anyway'}
              </Button>
            </div>
          </Panel>
        )}

        {mode === 'plan' && !loading && session?.status === 'FAILED' && (
          <div className="p-4 bg-[rgba(232,145,145,0.08)] border border-[rgba(232,145,145,0.25)] rounded-xl text-[0.85rem] text-[#E89191]">
            Recommendation generation failed: {userMessage({ response: { data: { error: session.error_message } } }, 'Unknown error')}
          </div>
        )}

        {mode === 'explore' && RECO_UI_V2 && (
          <div className="flex flex-col gap-4">
            <div className="flex flex-wrap items-center gap-2 text-[0.7rem]" style={{ color: '#8A9CB5' }}>
              <Badge size="sm" variant="default">Explore</Badge>
              <span>
                Unsaved sandbox. Results use these inputs; the full optimiser and guardrails run
                only when you build the plan.
              </span>
            </div>
            <QueryExplorer
              initialDna={session?.investor_dna_snapshot}
              onApply={handleApplyScreen}
              applying={applyingScreen}
            />
          </div>
        )}

        {mode === 'plan' && !loading && funds.length > 0 && (
          <div className="flex flex-col gap-4">
            {allocation && (session?.payload_is_stale || !allocation.policy_version) && (
              <div className="flex flex-wrap items-center gap-3 rounded-lg border border-[rgba(201,180,115,0.28)] bg-[rgba(201,180,115,0.06)] px-4 py-3">
                <span className="text-[0.75rem] leading-relaxed text-[#C9B473]">
                  This recommendation was generated by an <strong>older engine</strong>
                  {session?.payload_version ? ` (${session.payload_version})` : ''}, so some
                  figures may be stale. Regenerate to rebuild it with the current logic.
                </span>
                <Button size="sm" variant="primary" onClick={() => handleGenerate()} disabled={generating}>
                  {generating ? 'Regenerating…' : 'Regenerate now'}
                </Button>
              </div>
            )}

            <AllocationStrategies
              allocation={allocation}
              funds={funds}
              nFunds={nFunds}
              strategyIndex={strategyIndex}
              onStrategyChange={handleStrategyChange}
              onNFundsChange={handleDiversificationChange}
              onRegenerate={() => handleGenerate()}
              generating={generating}
            />

            <RecommendedFundsTable funds={funds} />

            <div role="group" className="reco-evidence-grid grid grid-cols-1 gap-4 lg:grid-cols-12 lg:items-stretch" aria-label="Performance and risk evidence">
              <div className="min-w-0 lg:col-span-6 xl:col-span-7">
                <GrowthComparison growth={growth} className="animate-fade-in h-full" />
              </div>
              <div className="min-w-0 lg:col-span-6 xl:col-span-5">
                <Panel
                  id="risk"
                  title="Risk"
                  subtitle="Who drives the risk · what the hedge does"
                  className="animate-fade-in flex h-full flex-col"
                  bodyClassName="flex flex-1 flex-col"
                >
                  <div className="flex-1">
                    <RiskContributionBars
                      weights={allocation?.weights}
                      riskContributions={allocation?.risk_contributions}
                      funds={funds}
                    />
                  </div>
                  <div className="mt-5">
                    <div className="label-xs mb-2">Hedge — with vs without the defensive sleeves</div>
                    <HedgeDumbbell hedge={allocation?.hedge} />
                  </div>
                </Panel>
              </div>
            </div>

            <p className="text-[0.65rem] leading-relaxed text-center" style={{ color: theme.text.muted }}>
              Tier is a category-relative quality/risk screen, not a forecast and not a SEBI rating.
              PRS is a coverage-aware redundancy measure, not a holdings-identity probability.
              This is not financial advice.
            </p>
          </div>
        )}
      </div>
    </Layout>
  )
}
