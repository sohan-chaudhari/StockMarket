import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { useAuth } from '../context/AuthContext'
import { useApiQuery } from '../lib/query'
import Layout from '../components/Layout'
import { Panel, Button, EmptyState } from '../components/ui'
import PageSkeleton from '../components/ui/PageSkeleton'
import Hero from '../components/dashboard/Hero'
import GoalCard from '../components/dashboard/GoalCard'
import DnaRadar from '../components/dashboard/DnaRadar'
import KpiStrip from '../components/dashboard/KpiStrip'
import ContributionDialog from '../components/goals/ContributionDialog'
import { theme } from '../lib/theme'
import { formatCompact, toNum } from '../lib/format'

function riskMeta(score) {
  if (score >= 70) return { label: 'Aggressive', variant: 'green', hex: theme.positive.base }
  if (score >= 40) return { label: 'Moderate', variant: 'amber', hex: theme.warning.base }
  return { label: 'Conservative', variant: 'blue', hex: theme.accent.light }
}

function yearsUntil(dateStr) {
  if (!dateStr) return null
  const ms = new Date(dateStr).getTime() - Date.now()
  if (!Number.isFinite(ms)) return null
  return ms / (365.25 * 24 * 3600 * 1000)
}

/**
 * Platform baseline expected CAGR by remaining horizon. This is an explicitly
 * labelled assumption used only to grade the required return — it is not a
 * forecast and never replaces a computed required CAGR.
 */
function baselineCagr(years) {
  const y = toNum(years)
  if (y == null) return 0.12
  if (y >= 10) return 0.12
  if (y >= 7) return 0.11
  if (y >= 5) return 0.10
  if (y >= 3) return 0.085
  return 0.07
}

function cagrVerdict(required, baseline) {
  if (required == null || baseline == null) return null
  const delta = required - baseline
  if (delta <= 0) {
    return {
      label: 'Comfortable',
      variant: 'green',
      color: theme.positive.base,
      border: theme.positive.border,
      bgSoft: theme.positive.bgSoft,
      note: 'Required growth sits within a realistic long-horizon equity band.',
    }
  }
  if (delta <= 0.03) {
    return {
      label: 'Stretch',
      variant: 'amber',
      color: theme.warning.base,
      border: theme.warning.border,
      bgSoft: theme.warning.bgSoft,
      note: 'Above the horizon baseline — achievable but it demands consistency and a favourable market.',
    }
  }
  return {
    label: 'Aggressive',
    variant: 'red',
    color: theme.negative.base,
    border: theme.negative.border,
    bgSoft: theme.negative.bgSoft,
    note: 'Well above a realistic baseline — consider a longer horizon or a larger monthly SIP.',
  }
}

function statusLine(goal, progress, requiredCagr, verdict) {
  if (!goal) return 'Set a goal to turn your investments into a measurable, motivating plan.'
  const pct = progress != null ? Math.round(progress * 100) : null
  const pace = requiredCagr != null ? `about ${(requiredCagr * 100).toFixed(1)}% a year` : null
  if (pct == null) return `Your ${goal.goal_name} goal is set — add a target amount to track funded progress.`
  if (verdict?.variant === 'green') {
    return `You're ${pct}% of the way to ${goal.goal_name}${pace ? ` and it needs ${pace}` : ''} — comfortably within reach.`
  }
  if (verdict?.variant === 'amber') {
    return `You're ${pct}% of the way to ${goal.goal_name}. It needs ${pace} — a stretch, so stay consistent.`
  }
  if (verdict?.variant === 'red') {
    return `You're ${pct}% of the way to ${goal.goal_name}. It needs ${pace}, above a realistic baseline — worth revisiting.`
  }
  return `You're ${pct}% of the way to ${goal.goal_name}. Keep going.`
}

function ScreenIcon() {
  return (
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <circle cx="12" cy="12" r="8" />
      <circle cx="12" cy="12" r="3.5" />
      <path d="M12 4v2M12 18v2M4 12h2M18 12h2" />
    </svg>
  )
}

function LoadingDashboard() {
  return <PageSkeleton label="Loading dashboard…" lines={6} />
}

export default function Dashboard() {
  const { user } = useAuth()
  const navigate = useNavigate()
  const [selectedGoalId, setSelectedGoalId] = useState(null)
  const [contribGoal, setContribGoal] = useState(null)

  // Cached (react-query): revisiting the dashboard is instant within staleTime and
  // the two requests run in parallel. No recompute, no duplicate round trips.
  const profileQuery = useApiQuery(['investor-profile'], '/investor/profile', undefined, {
    staleTime: 5 * 60 * 1000,
  })

  const firstName = user?.first_name || (user?.email ? user.email.split('@')[0] : 'investor')
  const loading = profileQuery.isLoading
  const noProfile = profileQuery.isError && profileQuery.error?.response?.status === 404
  // UX-001: a non-404 failure (500, network, timeout) used to fall through and render a
  // plausible-looking *empty* dashboard — the KPI strip simply disappeared and the goal card said
  // "No goal set". The user would conclude their data was gone. An unknown failure is now an
  // explicit error with a retry, never an empty book.
  const loadError = profileQuery.isError && !noProfile

  if (loading) {
    return <LoadingDashboard />
  }

  if (loadError) {
    return (
      <Layout>
        <Panel className="mx-auto max-w-2xl">
          <EmptyState
            title="We couldn't load your dashboard"
            reason="Your profile did not load — this is a connection problem, not an empty account."
            hint="Nothing has been changed. Try again, or reload the page."
          />
          <div className="mt-2 flex justify-center">
            <Button variant="primary" size="md" onClick={() => profileQuery.refetch()}>
              Try again
            </Button>
          </div>
        </Panel>
      </Layout>
    )
  }

  if (noProfile) {
    return (
      <Layout>
        <section className="animate-fade-in mx-auto max-w-2xl py-6 text-center">
          <div
            className="mx-auto mb-6 flex h-16 w-16 items-center justify-center rounded-2xl border"
            style={{ borderColor: theme.accent.border, background: theme.accent.bgSoft, color: theme.accent.light }}
          >
            <ScreenIcon />
          </div>
          <h1 className="text-[1.6rem] font-semibold text-[#E5E7EB] sm:text-[1.9rem]">
            Welcome{firstName ? `, ${firstName}` : ''}
          </h1>
          <p className="mx-auto mt-3 max-w-lg text-[0.9rem] leading-relaxed text-[#94A3B8]">
            You can browse funds freely. Add your Investor DNA to personalize recommendations,
            and set goals to track progress — both are optional.
          </p>
          <p className="mt-2 text-[0.75rem] text-[#8A9CB5]">
            No data is fabricated — every figure appears only once you provide it.
          </p>
          <div className="mt-6 flex flex-wrap justify-center gap-2">
            <Button variant="primary" size="md" onClick={() => navigate('/onboarding')}>
              Personalize me
            </Button>
            <Button variant="ghost" size="md" onClick={() => navigate('/screener')}>
              Browse funds
            </Button>
          </div>
        </section>
      </Layout>
    )
  }

  const profileData = profileQuery.data
  const profile = profileData?.profile
  const hasDna = Boolean(profile?.is_complete && profile?.investor_dna && Object.keys(profile.investor_dna).length > 0)
  const goals = profileData?.goals || []
  const primaryGoal = goals.find((g) => g.id === selectedGoalId) || goals.find((g) => g.is_primary) || goals[0]
  const riskScore = hasDna && profile?.risk_score != null ? Number(profile.risk_score) : null
  const { label: riskLabel } = riskMeta(riskScore ?? 0)

  const target = toNum(primaryGoal?.target_amount)
  const hasTarget = target != null && target > 0
  // Progress is computed server-side from (current_corpus + Σ contributions) / target.
  const progress = primaryGoal?.progress_pct != null ? primaryGoal.progress_pct : hasTarget ? 0 : null
  const yearsLeft = primaryGoal?.years_remaining != null
    ? primaryGoal.years_remaining
    : primaryGoal ? yearsUntil(primaryGoal.target_date) : null
  const requiredCagr = toNum(primaryGoal?.required_cagr)
  const baseline = baselineCagr(yearsLeft)
  const verdict = cagrVerdict(requiredCagr, baseline)

  // UX-038: a KPI that cannot be computed used to be *dropped*, so a three-card strip could quietly
  // become a one-card strip with no explanation. When the user does have a goal, an unavailable KPI
  // is now shown with a reason instead of vanishing.
  const unavailable = (label, reason) => ({ label, value: '—', caption: reason, color: theme.text.muted })
  const kpis = primaryGoal ? [
    hasTarget ? {
      label: 'Goal Target',
      prefix: '₹',
      value: formatCompact(target),
      caption: primaryGoal?.goal_name,
      color: theme.accent.light,
    } : unavailable('Goal Target', 'no target amount set'),
    yearsLeft != null ? {
      label: 'Years to Goal',
      value: yearsLeft.toFixed(1),
      suffix: 'y',
      caption: primaryGoal?.goal_name,
      color: theme.purple.light,
    } : unavailable('Years to Goal', 'no target date set'),
    requiredCagr != null ? (requiredCagr <= 0.0001 ? {
      label: 'Required CAGR',
      value: 'On track',
      caption: 'already funded',
      color: theme.positive.base,
    } : {
      label: 'Required CAGR',
      value: (requiredCagr * 100).toFixed(1),
      suffix: '%',
      caption: verdict?.label,
      color: verdict?.color,
    }) : unavailable('Required CAGR', 'needs a target amount and date'),
  ] : []

  return (
    <Layout>
      <Hero
        name={firstName}
        goalName={primaryGoal?.goal_name}
        statusLine={statusLine(primaryGoal, progress, requiredCagr, verdict)}
        onViewRecommendations={() => navigate('/recommendations')}
        onUpdateProfile={() => navigate('/profile')}
        onManageGoals={() => navigate('/goals')}
      />

      {!hasDna && (
        <div
          className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-lg border px-4 py-3"
          style={{ borderColor: theme.accent.border, background: theme.accent.bgSoft }}
        >
          <p className="m-0 text-[0.8rem] text-[#94A3B8]">
            Your Investor DNA isn't set. Recommendations run in <strong className="text-[#CBD2DC]">quality-only</strong> mode
            until you personalize — this is optional.
          </p>
          <Button variant="ghost" size="sm" onClick={() => navigate('/onboarding')}>
            Personalize
          </Button>
        </div>
      )}

      {goals.length > 1 && (
        <div className="mb-3 flex flex-wrap gap-2" role="tablist" aria-label="Your goals">
          {goals.map((g) => {
            const active = g.id === primaryGoal?.id
            return (
              <button
                key={g.id}
                type="button"
                role="tab"
                id={`tab-${g.id}`}
                aria-controls={`panel-${g.id}`}
                aria-selected={active}
                onClick={() => setSelectedGoalId(g.id)}
                className="rounded-full border px-3 py-1 text-[0.75rem] transition-colors"
                style={{
                  borderColor: active ? theme.accent.border : theme.border.whiteLow,
                  background: active ? theme.accent.bgSoft : 'transparent',
                  color: active ? theme.accent.light : '#94A3B8',
                }}
              >
                {g.goal_name}
                {g.is_primary ? ' · primary' : ''}
              </button>
            )
          })}
        </div>
      )}

      <div
        role={primaryGoal ? 'tabpanel' : undefined}
        id={primaryGoal ? `panel-${primaryGoal.id}` : undefined}
        aria-labelledby={primaryGoal ? `tab-${primaryGoal.id}` : undefined}
        tabIndex={primaryGoal ? 0 : undefined}
        className="mb-6 grid grid-cols-1 gap-4 lg:grid-cols-3"
      >
        <GoalCard
          goal={primaryGoal}
          progress={progress}
          yearsLeft={yearsLeft}
          requiredCagr={requiredCagr}
          baseline={baseline}
          verdict={verdict}
          onPlanGoal={() => navigate('/goals')}
          onAddContribution={primaryGoal ? () => setContribGoal(primaryGoal) : undefined}
        />
        <DnaRadar dna={profile?.investor_dna} riskScore={riskScore} riskLabel={riskScore != null ? riskLabel : null} />
      </div>

      {profile?.ai_summary ? (
        <Panel
          title="AI profile summary"
          subtitle="Narrated from your Investor DNA — refreshed whenever you update your profile"
          action={<img src="/leverage-ai.svg" alt="" aria-hidden="true" style={{ height: 20 }} />}
          className="animate-fade-in mb-6"
        >
          <p className="m-0 max-w-3xl text-[0.95rem] leading-relaxed text-[#CBD2DC]">{profile.ai_summary}</p>
        </Panel>
      ) : null}

      <KpiStrip items={kpis} />

      <ContributionDialog
        open={contribGoal != null}
        goal={contribGoal}
        onClose={() => setContribGoal(null)}
      />
    </Layout>
  )
}
