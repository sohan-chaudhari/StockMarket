import { useState } from 'react'
import { ArrowRight } from '../components/icons'
import { Link, useNavigate } from 'react-router-dom'
import { useApiQuery } from '../lib/query'
import { clearAccessToken } from '../lib/tokenStore'
import { deleteProfile } from '../api/investor'
import { useInvestorMutation } from '../components/profile/useInvestorMutations'
import Layout from '../components/Layout'
import DeleteAccountDialog from '../components/auth/DeleteAccountDialog'
import { Panel, Button, Badge, EmptyState } from '../components/ui'
import PageSkeleton from '../components/ui/PageSkeleton'
import ErrorState from '../components/ui/ErrorState'
import userMessage from '../lib/apiError'
import ProfileBasics from '../components/profile/ProfileBasics'
import ProfileRisk from '../components/profile/ProfileRisk'
import InvestorDna from '../components/profile/InvestorDna'
import ConfirmDialog from '../components/profile/ConfirmDialog'

function ProfileSkeleton() {
  return <PageSkeleton label="Loading profile…" lines={6} />
}

export default function Profile() {
  const navigate = useNavigate()
  const [confirmOpen, setConfirmOpen] = useState(false)
  const [deleteOpen, setDeleteOpen] = useState(false)

  const profileQuery = useApiQuery(['investor-profile'], '/investor/profile', undefined, {
    staleTime: 5 * 60 * 1000,
  })
  const resetMutation = useInvestorMutation(deleteProfile)

  const noProfile = profileQuery.isError && profileQuery.error?.response?.status === 404

  if (profileQuery.isLoading) {
    return <ProfileSkeleton />
  }

  if (noProfile) {
    return (
      <Layout>
        <section className="animate-fade-in mx-auto max-w-2xl py-8 text-center">
          <h1 className="text-[1.6rem] font-semibold text-[#E5E7EB]">No investor profile yet</h1>
          <p className="mx-auto mt-3 max-w-lg text-[0.9rem] leading-relaxed text-[#94A3B8]">
            Your profile captures risk, horizon and goals so every recommendation can be justified
            quantitatively. Nothing is inferred — build it and it is yours to edit anytime.
          </p>
          <div className="mt-6 flex justify-center">
            <Button variant="primary" size="md" onClick={() => navigate('/onboarding')}>
              Build my profile
            </Button>
          </div>
        </section>
      </Layout>
    )
  }

  if (profileQuery.isError) {
    return (
      <Layout>
        <ErrorState
          title="Could not load your profile"
          message={userMessage(profileQuery.error, 'The profile service did not respond.')}
          onRetry={() => profileQuery.refetch()}
          retrying={profileQuery.isFetching}
          className="animate-fade-in"
        />
      </Layout>
    )
  }

  const profile = profileQuery.data?.profile || {}
  const dna = profile.investor_dna || {}
  const goals = profileQuery.data?.goals || []
  const primaryGoal = goals.find((g) => g.is_primary) || goals[0]

  const resetProfile = () => {
    resetMutation.mutate(undefined, {
      onSuccess: () => {
        setConfirmOpen(false)
        navigate('/onboarding')
      },
    })
  }

  return (
    <Layout>
      <div className="mb-6 flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="m-0 text-[1.4rem] font-semibold text-[#E5E7EB]">Investor Profile</h1>
          <p className="mt-1 text-[0.8rem] text-[#94A3B8]">
            Edit the inputs that drive every score, suitability check and recommendation.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Link
            to="/goals"
            className="inline-flex h-9 items-center rounded-lg border border-[rgba(255,255,255,0.08)] px-4 text-sm text-[#9CA3B5] no-underline transition-colors hover:bg-[rgba(255,255,255,0.04)] hover:text-[#CBD2DC]"
          >
            Manage goals
          </Link>
          <Link
            to="/methodology"
            className="inline-flex h-9 items-center rounded-lg px-3 text-sm text-[#7BA8D0] no-underline hover:text-[#AEC0D8]"
          >
            Methodology <ArrowRight size={14} />
          </Link>
        </div>
      </div>

      {profile.ai_summary ? (
        <Panel
          title="AI profile summary"
          subtitle="Narrated from your Investor DNA — refreshed whenever you update"
          action={<img src="/leverage-ai.svg" alt="" aria-hidden="true" style={{ height: 20 }} />}
          className="animate-fade-in mb-4"
        >
          <p className="m-0 max-w-3xl text-[0.95rem] leading-relaxed text-[#CBD2DC]">{profile.ai_summary}</p>
        </Panel>
      ) : null}

      <div className="mb-4 grid grid-cols-1 gap-4 lg:grid-cols-2">
        <ProfileBasics profile={profile} />
        <ProfileRisk dna={dna} />
      </div>

      <div className="mb-4 grid grid-cols-1 gap-4 lg:grid-cols-3">
        <div className="lg:col-span-2">
          <InvestorDna dna={dna} riskScore={profile.risk_score} />
        </div>
        <Panel
          title="Goals"
          subtitle="Where this profile is pointed"
          action={
            <Link to="/goals" className="text-[0.8rem] text-[#7BA8D0] no-underline hover:text-[#AEC0D8]">
              Open <ArrowRight size={14} />
            </Link>
          }
          className="animate-fade-in"
        >
          {primaryGoal ? (
            <div className="flex flex-col gap-3">
              <div className="flex items-center justify-between gap-3">
                <span className="text-[0.9rem] font-medium text-[#E5E7EB]">{primaryGoal.goal_name}</span>
                <Badge variant="blue">Primary</Badge>
              </div>
              <p className="text-[0.75rem] text-[#94A3B8]">
                {goals.length} active goal{goals.length === 1 ? '' : 's'} tracked
                {primaryGoal.target_date ? ` · target ${primaryGoal.target_date}` : ''}
              </p>
            </div>
          ) : (
            <EmptyState title="No goals yet" reason="Goals are optional, but they turn investing into a measurable plan." />
          )}
        </Panel>
      </div>

      <Panel
        title="Reset profile"
        subtitle="Removes your profile, goals and contributions"
        className="animate-fade-in"
      >
        <div className="flex flex-wrap items-center justify-between gap-4">
          <p className="max-w-xl text-[0.8rem] leading-relaxed text-[#94A3B8]">
            Resetting deletes your Investor DNA and all linked goals. Onboarding will start fresh;
            nothing is kept or fabricated in the meantime.
          </p>
          <Button
            variant="ghost"
            size="md"
            className="!border-[rgba(232,145,145,0.25)] !text-[#E89191] hover:!bg-[rgba(232,145,145,0.08)]"
            onClick={() => setConfirmOpen(true)}
          >
            Reset profile
          </Button>
        </div>
        {resetMutation.isError ? (
          <p className="mt-3 text-[0.75rem] text-[#E89191]">
            {userMessage(resetMutation.error, 'Could not reset the profile.')}
          </p>
        ) : null}
      </Panel>

      <ConfirmDialog
        open={confirmOpen}
        title="Reset your investor profile?"
        message="This permanently deletes your Investor DNA, goals and contributions. You will be sent back to onboarding to start again."
        confirmLabel="Reset & onboard"
        danger
        busy={resetMutation.isPending}
        onConfirm={resetProfile}
        onCancel={() => setConfirmOpen(false)}
      />

      {/* Danger zone - account deletion, kept visually separate from the profile reset above.
          They are different actions: resetting the profile destroys your DNA and restarts
          onboarding; deleting the account signs you out everywhere and deactivates it. */}
      <Panel title="Account">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <p className="max-w-md text-[0.8rem] leading-relaxed text-[#8FA3B8]">
            Deleting your account signs you out of every device and deactivates it. Your records are
            retained for audit and your email address is released for reuse.
          </p>
          <Button
            variant="ghost"
            size="md"
            className="!border-[rgba(232,145,145,0.25)] !text-[#E89191] hover:!bg-[rgba(232,145,145,0.08)]"
            onClick={() => setDeleteOpen(true)}
          >
            Delete account
          </Button>
        </div>
      </Panel>

      <DeleteAccountDialog
        open={deleteOpen}
        onClose={() => setDeleteOpen(false)}
        onDeleted={() => {
          // The server already ended every session and cleared the httpOnly refresh cookie, so the
          // in-memory access token is the only credential left to drop.
          clearAccessToken()
          try { localStorage.removeItem('leveraged.assistant_chat') } catch { /* ignore */ }
          navigate('/login', { replace: true })
        }}
      />
    </Layout>
  )
}
