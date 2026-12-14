import { PillTabs } from "@/components/tv/controls"
import { useOptions } from "@/options/context"
import { FlowTab } from "./flow/FlowTab"
import { LevelsTab } from "./levels/LevelsTab"
import { OiTab } from "./oi/OiTab"
import { VolatilityTab } from "./volatility/VolatilityTab"

const TABS = [
  { value: "oi", label: "OI Walls & Heatmap" },
  { value: "flow", label: "Money Flow" },
  { value: "levels", label: "Big Money Levels" },
  { value: "volatility", label: "Volatility" },
] as const

type TabId = (typeof TABS)[number]["value"]

export function InsightsPage() {
  const { tab, go } = useOptions()
  const active: TabId = TABS.some((t) => t.value === tab) ? (tab as TabId) : "oi"
  // each tab puts this switch on its own toolbar line, next to its filters
  const tabs = <PillTabs<TabId> size="sm" label="Insight views" value={active} onChange={(v) => go("insights", v)} options={TABS} />

  return (
    <div className="ov-page ov-tabbody @container">
      {active === "oi" && <OiTab tabs={tabs} />}
      {active === "flow" && <FlowTab tabs={tabs} />}
      {active === "levels" && <LevelsTab tabs={tabs} />}
      {active === "volatility" && <VolatilityTab tabs={tabs} />}
    </div>
  )
}
