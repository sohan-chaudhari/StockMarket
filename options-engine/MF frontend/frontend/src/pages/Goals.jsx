import { useState } from 'react'
import { ArrowRight } from '../components/icons'
import { Link, useNavigate } from 'react-router-dom'
import { useApiQuery } from '../lib/query'
import { addGoal, updateGoal, deleteGoal, setPrimaryGoal } from '../api/investor'
import { useInvestorMutation } from '../components/profile/useInvestorMutations'
import Layout from '../components/Layout'
import { Panel, Button, MetricCard, EmptyState, LoadingOverlay } from '../components/ui'
import PageSkeleton from '../components/ui/PageSkeleton'
import ErrorState from '../components/ui/ErrorState'
import GoalCard from '../components/goals/GoalCard'
import GoalForm from '../components/goals/GoalForm'
import ConfirmDialog from '../components/profile/ConfirmDialog'
import userMessage from '../lib/apiError'
import { formatCompact, toNum } from '../lib/format'

function GoalsSkeleton() {
  return <PageSkeleton label="Loading goals…" lines={5} />
}

export default function Goals() {
  const navigate = useNavigate()
  const [addOpen, setAddOpen] = useState(false)
  const [editingId, setEditingId] = useState(null)
  const [expandedId, setExpandedId] = useState(null)
  const [deleteTarget, setDeleteTarget] = useState(null)

  const goalsQuery = useApiQuery(['investor-goals'], '/investor/goals', undefined, {
    staleTime: 2 * 60 * 1000,
  })

  const addMutation = useInvestorMutation(addGoal)
  const updateMutation = useInvestorMutation(({ id, patch }) => updateGoal(id, patch))
  const primaryMutation = useInvestorMutation(setPrimaryGoal)
  const deleteMutation = useInvestorMutation(({ id, hard }) => deleteGoal(id, hard))

  const noProfile = goalsQuery.isError && goalsQuery.error?.response?.status === 404

  if (goalsQuery.isLoading) {
    return <GoalsSkeleton />
  }

  if (noProfile) {
    return (
      <Layout>
        <section className="animate-fade-in mx-auto max-w-2xl py-8 text-center">
          <h1 className="text-[1.6rem] font-semibold text-[#E5E7EB]">Build your profile first</h1>
          <p className="mx-auto mt-3 max-w-lg text-[0.9rem] leading-relaxed text-[#94A3B8]">
            Goals attach to an investor profile so the required return can be computed against your
            horizon and risk. Create the profile, then add as many goals as you like.
          </p>
          <div className="mt-6 flex justify-center gap-3">
            <Button variant="primary" size="md" onClick={() => navigate('/onboarding')}>
              Go to onboarding
            </Button>
            <Link
              to="/goal-planner"
              className="inline-flex h-9 items-center rounded-lg border border-[rgba(255,255,255,0.08)] px-4 text-sm text-[#9CA3B5] no-underline hover:text-[#CBD2DC]"
            >
              What-if calculator
            </Link>
          </div>
        </section>
      </Layout>
    )
  }

  if (goalsQuery.isError) {
    return (
      <Layout>
        <ErrorState
          title="Could not load your goals"
          message={userMessage(goalsQuery.error, 'The goals service did not respond.')}
          onRetry={() => goalsQuery.refetch()}
          retrying={goalsQuery.isFetching}
          className="animate-fade-in"
        />
      </Layout>
    )
  }

  const goals = goalsQuery.data?.goals || []
  const totalTarget = goals.reduce((sum, g) => sum + (toNum(g.target_amount) ?? 0), 0)
  const totalFunded = goals.reduce((sum, g) => {
    const funded = toNum(g.funded_amount)
    if (funded != null) return sum + funded
    return sum + (toNum(g.current_corpus) ?? 0) + (toNum(g.contributions_total) ?? 0)
  }, 0)

  return (
    <Layout>
      <div className="mb-6 flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="m-0 text-[1.4rem] font-semibold text-[#E5E7EB]">Goals</h1>
          <p className="mt-1 text-[0.8rem] text-[#94A3B8]">
            Track multiple goals, log contributions and see the return each one requires.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Link
            to="/profile"
            className="inline-flex h-9 items-center rounded-lg border border-[rgba(255,255,255,0.08)] px-4 text-sm text-[#9CA3B5] no-underline transition-colors hover:bg-[rgba(255,255,255,0.04)] hover:text-[#CBD2DC]"
          >
            Investor profile
          </Link>
          <Link
            to="/goal-planner"
            className="inline-flex h-9 items-center rounded-lg px-3 text-sm text-[#7BA8D0] no-underline hover:text-[#AEC0D8]"
          >
            What-if calculator <ArrowRight size={14} />
          </Link>
        </div>
      </div>

      {addOpen ? (
        <div className="relative mb-4">
          <Panel title="Add a goal" subtitle="All fields feed the required-return calculation" className="animate-fade-in">
            <GoalForm
              onSubmit={(payload) => addMutation.mutate(payload, { onSuccess: () => setAddOpen(false) })}
              onCancel={() => setAddOpen(false)}
              submitting={addMutation.isPending}
              error={addMutation.isError ? addMutation.error : null}
              submitLabel="Add goal"
            />
          </Panel>
          <LoadingOverlay show={addMutation.isPending} label="Saving…" />
        </div>
      ) : goals.length > 0 ? (
        <div className="mb-4 flex justify-end">
          <Button variant="primary" size="md" onClick={() => setAddOpen(true)}>
            + Add goal
          </Button>
        </div>
      ) : null}

      {goals.length === 0 && !addOpen ? (
        <Panel className="animate-fade-in">
          <EmptyState
            title="No goals yet"
            reason="Goals are entirely optional — add one whenever you want a target to aim at."
            hint="Use the what-if calculator to size a goal before saving it."
          />
          <div className="mt-2 flex justify-center gap-3">
            <Button variant="primary" size="md" onClick={() => setAddOpen(true)}>
              Add your first goal
            </Button>
            <Link
              to="/goal-planner"
              className="inline-flex h-9 items-center rounded-lg border border-[rgba(255,255,255,0.08)] px-4 text-sm text-[#9CA3B5] no-underline hover:text-[#CBD2DC]"
            >
              Open calculator
            </Link>
          </div>
        </Panel>
      ) : null}

      {goals.length > 0 && (
        <>
          <div className="mb-4 grid grid-cols-1 gap-4 sm:grid-cols-3">
            <MetricCard index={0} label="Active goals" value={goals.length} color="blue" />
            <MetricCard index={1} label="Total funded" value={`₹${formatCompact(totalFunded)}`} color="green" />
            <MetricCard index={2} label="Total target" value={`₹${formatCompact(totalTarget)}`} color="purple" />
          </div>

          <div className="grid grid-cols-1 gap-4">
            {goals.map((goal) => (
              <GoalCard
                key={goal.id}
                goal={goal}
                expanded={expandedId === goal.id}
                onToggle={() => setExpandedId((id) => (id === goal.id ? null : goal.id))}
                onEdit={() => setEditingId(goal.id)}
                onSetPrimary={() => primaryMutation.mutate(goal.id)}
                onDelete={() => setDeleteTarget(goal)}
                isUpdating={primaryMutation.isPending || deleteMutation.isPending}
                isSaving={editingId === goal.id && updateMutation.isPending}
                editSlot={
                  editingId === goal.id ? (
                    <GoalForm
                      initial={goal}
                      onSubmit={(payload) =>
                        updateMutation.mutate({ id: goal.id, patch: payload }, { onSuccess: () => setEditingId(null) })
                      }
                      onCancel={() => setEditingId(null)}
                      submitting={updateMutation.isPending}
                      error={updateMutation.isError ? updateMutation.error : null}
                    />
                  ) : null
                }
              />
            ))}
          </div>
        </>
      )}

      <ConfirmDialog
        open={deleteTarget != null}
        title={`Delete “${deleteTarget?.goal_name || 'this goal'}”?`}
        message="Archiving hides the goal and its progress but keeps the record. Deleting permanently removes the goal and all its contributions."
        confirmLabel="Archive"
        secondaryLabel="Delete permanently"
        danger
        busy={deleteMutation.isPending}
        onConfirm={() => deleteMutation.mutate({ id: deleteTarget.id, hard: false }, { onSuccess: () => setDeleteTarget(null) })}
        onSecondary={() => deleteMutation.mutate({ id: deleteTarget.id, hard: true }, { onSuccess: () => setDeleteTarget(null) })}
        onCancel={() => setDeleteTarget(null)}
      />
    </Layout>
  )
}
