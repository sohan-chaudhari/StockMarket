import { useEffect, useMemo, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { getProfile, saveProfile, addGoal } from '../api/investor'
import { Panel, Button, Badge } from '../components/ui'
import PageSkeleton from '../components/ui/PageSkeleton'
import userMessage from '../lib/apiError'
import StepIndicator from '../components/onboarding/StepIndicator'
import OptionCard from '../components/onboarding/OptionCard'
import FieldLabel from '../components/onboarding/FieldLabel'
import DnaResult from '../components/onboarding/DnaResult'
import AmountInput from '../components/inputs/AmountInput'
import SipInput from '../components/inputs/SipInput'

const ENTRY = -1
const GOAL_STEP = 4
const REVIEW_STEP = 5
const DNA_STEP = 6

const STEPS = ['Investment Horizon', 'Market Reaction', 'Equity Comfort', 'Liquidity Needs', 'Goal Setup', 'Review', 'Your Investor DNA']

const QUESTIONS = [
  {
    key: 'horizon', step: 0,
    title: 'How long do you plan to stay invested?',
    subtitle: 'Longer horizons allow for more equity exposure and compounding. Optional — skip if unsure.',
    options: [
      { value: 0, label: 'Less than 1 year', description: 'Short-term, likely debt/liquid funds' },
      { value: 5, label: '1–3 years', description: 'Short-medium term focus' },
      { value: 10, label: '3–5 years', description: 'Medium-term wealth creation' },
      { value: 15, label: '5–10 years', description: 'Long-term growth potential' },
      { value: 20, label: 'More than 10 years', description: 'Full equity compounding advantage' },
    ],
  },
  {
    key: 'market_reaction', step: 1,
    title: 'If your portfolio dropped 30% in a year, you would…',
    subtitle: 'Your emotional response to losses matters as much as your financial capacity. Optional.',
    options: [
      { value: 0, label: 'Sell everything immediately', description: 'Capital preservation is critical' },
      { value: 6, label: 'Sell a significant portion', description: 'Very risk-averse' },
      { value: 13, label: 'Hold and wait anxiously', description: 'Moderate risk tolerance' },
      { value: 19, label: 'Hold with confidence', description: 'High risk tolerance' },
      { value: 25, label: 'Invest more at lower prices', description: 'Contrarian — very high risk tolerance' },
    ],
  },
  {
    key: 'equity_comfort', step: 2,
    title: 'What percentage of your portfolio are you comfortable holding in equities?',
    subtitle: 'Equity allocations drive long-term returns but carry short-term volatility. Optional.',
    options: [
      { value: 0, label: '0–20%', description: 'Conservative — mostly debt' },
      { value: 5, label: '20–40%', description: 'Moderately conservative' },
      { value: 10, label: '40–60%', description: 'Balanced' },
      { value: 15, label: '60–80%', description: 'Growth-oriented' },
      { value: 20, label: '80–100%', description: 'Aggressive equity investor' },
    ],
  },
  {
    key: 'liquidity_need', step: 3,
    title: 'How quickly might you need to access this invested money?',
    subtitle: 'Liquidity needs determine fund category eligibility. Optional.',
    options: [
      { value: 0, label: 'Within 1 month', description: 'Needs liquid/overnight funds' },
      { value: 4, label: '1–6 months', description: 'Ultra-short term focus' },
      { value: 8, label: '6 months – 2 years', description: 'Short-to-medium term' },
      { value: 12, label: '2–5 years', description: 'Medium-term lock-in acceptable' },
      { value: 15, label: 'More than 5 years', description: 'No near-term liquidity requirement' },
    ],
  },
]

const GOAL_TYPES = [
  { value: 'RETIREMENT', label: 'Retirement' },
  { value: 'EDUCATION', label: 'Education' },
  { value: 'HOUSE', label: 'Home Purchase' },
  { value: 'EMERGENCY', label: 'Emergency Fund' },
  { value: 'WEALTH', label: 'Wealth Creation' },
  { value: 'OTHER', label: 'Other' },
]

// ── Questionnaire <-> stored DNA mapping ─────────────────────────────────────
// The backend persists a canonical vector; these maps translate the option
// values the UI uses into that vector and back again for editing.
const HORIZON_TO_YEARS = { 0: 1, 5: 2, 10: 4, 15: 7, 20: 15 }
const LIQUIDITY_TO_ENUM = { 0: 'HIGH', 4: 'HIGH', 8: 'MEDIUM', 12: 'MEDIUM', 15: 'LOW' }
const EQUITY_TO_PCT = { 0: 10, 5: 30, 10: 50, 15: 70, 20: 90 }
const REACTION_TO_ENUM = { 0: 'SELL_ALL', 6: 'SELL_PARTIAL', 13: 'STAY', 19: 'STAY', 25: 'BUY_MORE' }

const GOAL_TYPE_TO_PRIMARY = {
  RETIREMENT: 'RETIREMENT',
  EDUCATION: 'CHILD_EDUCATION',
  HOUSE: 'WEALTH_GROWTH',
  EMERGENCY: 'CAPITAL_PROTECTION',
  WEALTH: 'WEALTH_GROWTH',
  OTHER: 'WEALTH_GROWTH',
}

const PRIMARY_TO_GOAL_TYPE = {
  WEALTH_GROWTH: 'WEALTH',
  WEALTH: 'WEALTH',
  RETIREMENT: 'RETIREMENT',
  CHILD_EDUCATION: 'EDUCATION',
  EDUCATION: 'EDUCATION',
  TAX_SAVING: 'OTHER',
  INCOME: 'OTHER',
  CAPITAL_PROTECTION: 'EMERGENCY',
}

const initialAnswers = { horizon: null, market_reaction: null, equity_comfort: null, liquidity_need: null }
const initialGoal = { goal_name: '', goal_type: 'WEALTH', target_year: '', target_amount: '', monthly_sip_allocation: '', current_corpus: '' }

function mapDnaToAnswers(dna) {
  const d = dna || {}
  const years = Number(d.investment_horizon_years ?? 10)
  const horizon = years <= 1.5 ? 0 : years <= 3 ? 5 : years <= 5.5 ? 10 : years <= 11 ? 15 : 20

  const equityPct = Number(d.equity_comfort ?? 50)
  const equity = equityPct <= 20 ? 0 : equityPct <= 40 ? 5 : equityPct <= 60 ? 10 : equityPct <= 80 ? 15 : 20

  const liquidity = d.liquidity_need === 'HIGH' ? 0 : d.liquidity_need === 'LOW' ? 15 : 8
  const reaction = d.market_volatility_reaction === 'SELL_ALL' ? 0
    : d.market_volatility_reaction === 'SELL_PARTIAL' ? 6
      : d.market_volatility_reaction === 'BUY_MORE' ? 25
        : 13

  return { horizon, market_reaction: reaction, equity_comfort: equity, liquidity_need: liquidity }
}

function mapGoalsToGoal(goals) {
  const g = goals?.find((x) => x.is_primary) ?? goals?.[0]
  if (!g) return null
  const knownType = GOAL_TYPES.some((t) => t.value === g.goal_type)
  return {
    id: g.id,
    goal: {
      goal_name: g.goal_name ?? '',
      goal_type: knownType ? g.goal_type : (PRIMARY_TO_GOAL_TYPE[g.goal_type] ?? 'WEALTH'),
      target_year: g.target_date ? Number(String(g.target_date).slice(0, 4)) : '',
      target_amount: g.target_amount != null ? g.target_amount : '',
      monthly_sip_allocation: g.monthly_sip_allocation != null ? g.monthly_sip_allocation : '',
      current_corpus: g.current_corpus != null ? g.current_corpus : '',
    },
  }
}

function isGoalComplete(goal) {
  const amt = Number(goal.target_amount)
  return Boolean(
    goal.goal_name?.trim() && goal.goal_type && goal.target_year &&
    Number.isFinite(amt) && amt >= 100000 && amt <= 500000000,
  )
}

function goalValidationError(goal) {
  const any = Boolean(
    goal.goal_name || goal.target_year || goal.target_amount || goal.monthly_sip_allocation || goal.current_corpus,
  )
  if (!any) return ''
  if (!goal.goal_name?.trim()) return 'Please name your goal, or use “Skip goal for now”.'
  if (!goal.goal_type) return 'Please choose a goal type.'
  if (!goal.target_year) return 'Please set a target year.'
  const amt = Number(goal.target_amount)
  if (!Number.isFinite(amt) || amt < 100000 || amt > 500000000) {
    return 'Target amount must be between ₹1 lakh and ₹50 crore.'
  }
  return ''
}

function buildQuestionnaire(answers, goal) {
  return {
    investment_horizon_years: HORIZON_TO_YEARS[answers.horizon] ?? 10,
    primary_goal: GOAL_TYPE_TO_PRIMARY[goal.goal_type] || 'WEALTH_GROWTH',
    monthly_sip_capacity: goal.monthly_sip_allocation ? parseFloat(goal.monthly_sip_allocation) : 0,
    liquidity_need: LIQUIDITY_TO_ENUM[answers.liquidity_need] ?? 'MEDIUM',
    tax_bracket: 30,
    equity_comfort: EQUITY_TO_PCT[answers.equity_comfort] ?? 60,
    market_volatility_reaction: REACTION_TO_ENUM[answers.market_reaction] ?? 'STAY',
    existing_investments: {},
    exclude_sectors: [],
  }
}

function goalPayload(goal) {
  return {
    goal_name: goal.goal_name.trim(),
    goal_type: goal.goal_type,
    target_date: goal.target_year ? `${goal.target_year}-12-31` : '',
    target_amount: Number(goal.target_amount),
    monthly_sip_allocation: goal.monthly_sip_allocation ? Number(goal.monthly_sip_allocation) : 0,
    current_corpus: goal.current_corpus ? Number(goal.current_corpus) : 0,
    is_primary: true,
  }
}

export default function Onboarding() {
  const navigate = useNavigate()
  const queryClient = useQueryClient()

  const [step, setStep] = useState(ENTRY)
  const [answers, setAnswers] = useState(initialAnswers)
  const [goal, setGoal] = useState(initialGoal)
  const [goalSkipped, setGoalSkipped] = useState(false)
  const [existingGoalId, setExistingGoalId] = useState(null)
  const [isEditing, setIsEditing] = useState(false)
  const [hydrated, setHydrated] = useState(false)
  const [storedProfile, setStoredProfile] = useState(null)
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)

  // Preload the existing profile (if any) so editing starts from what is stored.
  const profileQuery = useQuery({
    queryKey: ['investor-profile'],
    queryFn: async () => (await getProfile()).data,
    retry: false,
    staleTime: 5 * 60 * 1000,
  })

  useEffect(() => {
    if (hydrated || profileQuery.isPending) return
    const payload = profileQuery.data
    const profile = payload?.profile
    if (profile?.investor_dna) {
      setAnswers(mapDnaToAnswers(profile.investor_dna))
      setIsEditing(true)
    }
    const mapped = mapGoalsToGoal(payload?.goals)
    if (mapped) {
      setGoal(mapped.goal)
      setExistingGoalId(mapped.id)
    }
    setHydrated(true)
  }, [hydrated, profileQuery.isPending, profileQuery.data])

  const question = useMemo(() => QUESTIONS.find((q) => q.step === step), [step])
  const isQuestionStep = Boolean(question)

  const goExit = () => navigate('/dashboard')
  const goBack = () => setStep((s) => (s > 0 ? s - 1 : ENTRY))

  const handleSkip = () => {
    setError('')
    if (step === GOAL_STEP) setGoalSkipped(true)
    if (step < REVIEW_STEP) setStep(step + 1)
  }

  const handleContinue = () => {
    setError('')
    if (step === GOAL_STEP) {
      const validation = goalValidationError(goal)
      if (validation) {
        setError(validation)
        return
      }
    }
    if (step < REVIEW_STEP) setStep(step + 1)
  }

  const handleSave = async () => {
    setError('')
    const validation = goalValidationError(goal)
    if (validation) {
      setError(validation)
      return
    }
    setSaving(true)
    try {
      await saveProfile(buildQuestionnaire(answers, goal))
      if (!existingGoalId && !goalSkipped && isGoalComplete(goal)) {
        await addGoal(goalPayload(goal))
      }
      queryClient.invalidateQueries({ queryKey: ['investor-profile'] })
      queryClient.invalidateQueries({ queryKey: ['investor-goals'] })

      // Render the result from the persisted vector, never a client recompute.
      const res = await getProfile()
      setStoredProfile(res.data.profile)
      setStep(DNA_STEP)
    } catch (err) {
      setError(userMessage(err, 'Something went wrong. Please try again.'))
    } finally {
      setSaving(false)
    }
  }

  const updateGoal = (patch) => {
    setGoalSkipped(false)
    setGoal((g) => ({ ...g, ...patch }))
  }

  if (!hydrated) {
    return <PageSkeleton label="Loading your profile…" lines={6} />
  }

  const reviewGoal = !goalSkipped && isGoalComplete(goal)

  return (
    <div className="flex min-h-screen items-center justify-center bg-[#0A0A0A] px-4 py-12">
      <div className="w-full max-w-[560px]">
        <div className="mb-8 text-center">
          <div className="brand-badge mb-3 inline-block px-4 py-1 text-base">
            <span className="brand-highlight">L</span>everage
            <span className="ml-1 text-[0.7rem] font-normal text-[#8A9CB5]">MF</span>
          </div>
          <p className="text-[0.95rem] text-[#94A3B8]">
            {isEditing ? 'Update your investor profile' : 'Build your investor profile'}
          </p>
        </div>

        <Panel className="animate-fade-in">
          {step === ENTRY ? (
            <EntryChoice
              isEditing={isEditing}
              onPersonalize={() => setStep(0)}
              onSkip={goExit}
              onExit={goExit}
            />
          ) : (
            <>
              <div className="mb-6 flex items-center justify-between gap-4">
                <StepIndicator current={step} total={STEPS.length} />
                <div className="flex items-center gap-3">
                  <span className="val-sm">{step + 1} / {STEPS.length}</span>
                  <button
                    type="button"
                    onClick={goExit}
                    className="text-[0.75rem] text-[#94A3B8] transition-colors hover:text-[#E5E7EB]"
                  >
                    Not now
                  </button>
                </div>
              </div>

              <h2 className="mb-2 text-[1.25rem] font-semibold text-[#E5E7EB]">{STEPS[step]}</h2>

              {isQuestionStep && (
                <>
                  <p className="mb-5 text-[0.9rem] leading-relaxed text-[#8A9CB5]">{question.subtitle}</p>
                  <div className="flex flex-col gap-2.5">
                    {question.options.map((opt) => (
                      <OptionCard
                        key={opt.value}
                        option={opt}
                        selected={answers[question.key] === opt.value}
                        onSelect={(v) => setAnswers((a) => ({ ...a, [question.key]: v }))}
                      />
                    ))}
                  </div>
                </>
              )}

              {step === GOAL_STEP && (
                <GoalStep goal={goal} onChange={updateGoal} />
              )}

              {step === REVIEW_STEP && (
                <ReviewStep answers={answers} goal={goal} reviewGoal={reviewGoal} />
              )}

              {step === DNA_STEP && storedProfile && (
                <DnaResult dna={storedProfile.investor_dna} />
              )}

              {error && (
                <div className="mt-4 rounded-lg border border-[rgba(232,145,145,0.25)] bg-[rgba(232,145,145,0.08)] px-4 py-3 text-[0.85rem] text-[#E89191]">
                  {error}
                </div>
              )}

              <div className="mt-6 flex flex-wrap items-center gap-3">
                <Button variant="ghost" size="md" onClick={goBack}>
                  Back
                </Button>
                <div className="flex-1" />

                {step < REVIEW_STEP && (
                  <Button variant="subtle" size="md" onClick={handleSkip}>
                    {step === GOAL_STEP ? 'Skip goal for now' : 'Skip'}
                  </Button>
                )}

                {step < REVIEW_STEP && (
                  <Button variant="primary" size="md" onClick={handleContinue}>
                    Continue
                  </Button>
                )}

                {step === REVIEW_STEP && (
                  <Button variant="primary" size="md" onClick={handleSave} disabled={saving}>
                    {saving ? 'Saving…' : 'Save & see my DNA'}
                  </Button>
                )}

                {step === DNA_STEP && (
                  <>
                    <Button variant="ghost" size="md" onClick={() => navigate('/recommendations')}>
                      See recommendations
                    </Button>
                    <Button variant="primary" size="md" onClick={goExit}>
                      Go to dashboard
                    </Button>
                  </>
                )}
              </div>
            </>
          )}
        </Panel>
      </div>
    </div>
  )
}

function EntryChoice({ isEditing, onPersonalize, onSkip, onExit }) {
  return (
    <div className="flex flex-col gap-4">
      <div className="flex items-start justify-between gap-4">
        <div>
          <div className="label-md mb-1">Investor setup — optional</div>
          <h2 className="text-[1.25rem] font-semibold text-[#E5E7EB]">
            {isEditing ? 'Your profile is saved' : 'How would you like to start?'}
          </h2>
        </div>
        <button
          type="button"
          onClick={onExit}
          className="shrink-0 text-[0.75rem] text-[#94A3B8] transition-colors hover:text-[#E5E7EB]"
        >
          Not now
        </button>
      </div>

      <p className="text-[0.9rem] leading-relaxed text-[#94A3B8]">
        Personalization is completely optional. You can browse funds right away and set up your
        Investor DNA whenever you like.
      </p>

      <button
        type="button"
        onClick={onPersonalize}
        className="w-full rounded-lg border border-[rgba(74,127,179,0.3)] bg-[rgba(74,127,179,0.06)] px-4 py-4 text-left transition-colors hover:bg-[rgba(74,127,179,0.12)]"
      >
        <div className="text-[1rem] font-semibold text-[#E5E7EB]">Personalize me</div>
        <div className="mt-1 text-[0.85rem] leading-relaxed text-[#94A3B8]">
          Answer four quick questions so every recommendation is tailored to your horizon, comfort
          and liquidity needs.
        </div>
      </button>

      <button
        type="button"
        onClick={onSkip}
        className="w-full rounded-lg border border-[rgba(255,255,255,0.08)] bg-[rgba(255,255,255,0.02)] px-4 py-4 text-left transition-colors hover:bg-[rgba(255,255,255,0.05)]"
      >
        <div className="text-[1rem] font-semibold text-[#E5E7EB]">Skip for now</div>
        <div className="mt-1 text-[0.85rem] leading-relaxed text-[#94A3B8]">
          Go straight to the dashboard without saving anything. You can set up your profile later.
        </div>
      </button>
    </div>
  )
}

function GoalStep({ goal, onChange }) {
  return (
    <div className="flex flex-col gap-3">
      <p className="text-[0.9rem] leading-relaxed text-[#8A9CB5]">
        Add a primary goal so we can compute the required return. This is optional — skip it and add
        one later from your dashboard.
      </p>
      <div>
        <FieldLabel required>Goal Name</FieldLabel>
        <input className="input-glass" placeholder="e.g. Retirement corpus" value={goal.goal_name} onChange={(e) => onChange({ goal_name: e.target.value })} />
      </div>
      <div>
        <FieldLabel required>Goal Type</FieldLabel>
        <select className="input-glass cursor-pointer" value={goal.goal_type} onChange={(e) => onChange({ goal_type: e.target.value })}>
          {GOAL_TYPES.map((g) => <option key={g.value} value={g.value}>{g.label}</option>)}
        </select>
      </div>
      <div className="grid grid-cols-2 gap-3">
        <div>
          <FieldLabel required>Target Year</FieldLabel>
          <input
            type="number"
            className="input-glass"
            placeholder="2050"
            min={new Date().getFullYear() + 1}
            max={new Date().getFullYear() + 70}
            value={goal.target_year}
            onChange={(e) => onChange({ target_year: e.target.value })}
          />
        </div>
        <div>
          <FieldLabel required>Target Amount (₹1 L – ₹50 Cr)</FieldLabel>
          <AmountInput
            value={goal.target_amount}
            onChange={(v) => onChange({ target_amount: v })}
            min={100000}
            max={500000000}
            placeholder="50"
          />
        </div>
      </div>
      <div className="grid grid-cols-2 gap-3">
        <div>
          <FieldLabel>Monthly SIP</FieldLabel>
          <SipInput value={goal.monthly_sip_allocation} onChange={(v) => onChange({ monthly_sip_allocation: v })} />
        </div>
        <div>
          <FieldLabel>Current Corpus</FieldLabel>
          <AmountInput value={goal.current_corpus} onChange={(v) => onChange({ current_corpus: v })} min={0} max={500000000} placeholder="5" />
        </div>
      </div>
    </div>
  )
}

function ReviewStep({ answers, goal, reviewGoal }) {
  return (
    <div className="flex flex-col gap-3">
      <div className="rounded-lg border border-[rgba(255,255,255,0.06)] bg-[rgba(255,255,255,0.02)] p-4">
        <div className="label-md mb-3">Your investor profile</div>
        <div className="flex flex-col gap-2.5">
          {QUESTIONS.map((q) => {
            const selected = q.options.find((o) => o.value === answers[q.key])
            return (
              <div key={q.key} className="flex items-center justify-between gap-3 text-[0.85rem]">
                <span className="text-[#8A9CB5]">{STEPS[q.step]}</span>
                {selected
                  ? <span className="font-medium text-[#E5E7EB]">{selected.label}</span>
                  : <Badge variant="default">Skipped</Badge>}
              </div>
            )
          })}
        </div>
      </div>

      {reviewGoal ? (
        <div className="rounded-lg border border-[rgba(255,255,255,0.06)] bg-[rgba(255,255,255,0.02)] p-4">
          <div className="label-md mb-2">Primary Goal</div>
          <div className="text-[0.9rem] font-medium text-[#E5E7EB]">{goal.goal_name}</div>
          <div className="mt-1 text-[0.8rem] text-[#8A9CB5]">
            Target: ₹{Number(goal.target_amount || 0).toLocaleString('en-IN')} by {goal.target_year}
            {goal.monthly_sip_allocation && ` · SIP: ₹${parseFloat(goal.monthly_sip_allocation).toLocaleString('en-IN')}/mo`}
          </div>
        </div>
      ) : (
        <div className="flex items-center justify-between gap-3 rounded-lg border border-[rgba(255,255,255,0.06)] bg-[rgba(255,255,255,0.02)] p-4">
          <span className="text-[0.85rem] text-[#8A9CB5]">Primary goal</span>
          <Badge variant="default">Skipped</Badge>
        </div>
      )}

      <p className="text-center text-[0.8rem] leading-relaxed text-[#8A9CB5]">
        Skipped questions fall back to sensible defaults. Nothing is mandatory — you can update your
        profile anytime from the dashboard.
      </p>
    </div>
  )
}
