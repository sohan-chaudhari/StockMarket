import { Button } from '../ui'

/**
 * Dashboard hero — greeting, primary goal, and one motivating status line.
 * Purely presentational: every value is computed from real profile/goal data
 * on the page. Never invents a goal or a projected number.
 */
export default function Hero({ name, goalName, statusLine, onViewRecommendations, onUpdateProfile, onManageGoals }) {
  return (
    <section className="animate-fade-in mb-6">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
        <div className="min-w-0">
          <p className="text-[0.75rem] font-medium uppercase tracking-[0.14em] text-[#8A9CB5]">
            Welcome back, {name}
          </p>
          <h1 className="mt-2 text-[1.6rem] font-semibold leading-tight text-[#E5E7EB] sm:text-[1.9rem]">
            {goalName ? (
              <>
                Your goal: <span className="text-gradient">{goalName}</span>
              </>
            ) : (
              'Your investment dashboard'
            )}
          </h1>
          <p className="mt-2 max-w-2xl text-[0.9rem] leading-relaxed text-[#94A3B8]">{statusLine}</p>
        </div>
        <div className="flex shrink-0 flex-wrap gap-2">
          <Button variant="primary" size="md" onClick={onViewRecommendations}>
            View recommendations
          </Button>
          {onManageGoals && (
            <Button variant="ghost" size="md" onClick={onManageGoals}>
              Goals
            </Button>
          )}
          <Button variant="ghost" size="md" onClick={onUpdateProfile}>
            Profile
          </Button>
        </div>
      </div>
    </section>
  )
}
