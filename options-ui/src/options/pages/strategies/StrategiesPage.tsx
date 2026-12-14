import { Straddle } from "./Straddle"

/** Straddle & strangle: live combined-premium charts. Saved drafts live in the Options panel. */
export function StrategiesPage() {
  return (
    <div className="ov-page @container">
      <div className="ov-tabbody flex min-h-0 flex-1 flex-col pt-2">
        <Straddle />
      </div>
    </div>
  )
}
