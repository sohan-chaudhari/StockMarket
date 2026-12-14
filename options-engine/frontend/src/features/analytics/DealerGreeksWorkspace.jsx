import React from 'react'
import GammaExposureSection from './sections/GammaExposureSection'
import DeltaExposureSection from './sections/DeltaExposureSection'
import VannaExposureSection from './sections/VannaExposureSection'
import CharmExposureSection from './sections/CharmExposureSection'
import WorkspaceTabs, { useWorkspaceTab } from './WorkspaceTabs'

// The four dealer-hedging Greeks share an identical page skeleton (hero
// metric -> intensity map/profile -> concentration ruler -> insight ->
// strike table) and are consumed together when reading dealer positioning,
// so the IA audit merged them from four separate nav entries into one
// workspace with a segmented control. The individual section components are
// mounted UNCHANGED — this wrapper only owns which one is visible — so each
// keeps its own polling/store slice and the merge carries no logic risk.
// The old /analytics/{gex,dex,vex,charm} routes still resolve to the
// standalone sections (kept in AnalyticsDashboard's SECTION_COMPONENTS) so
// existing deep links never break; only the sidebar is consolidated.
const GREEKS = [
  { key: 'gamma', label: 'Gamma', glyph: 'Γ', caption: 'How dealer hedging DAMPENS (long gamma) or AMPLIFIES (short gamma) moves.', Component: GammaExposureSection },
  { key: 'delta', label: 'Delta', glyph: 'Δ', caption: 'Net directional exposure dealers must hedge — the rally-dampener vs. move-amplifier read.', Component: DeltaExposureSection },
  { key: 'vanna', label: 'Vanna', glyph: 'V', caption: 'How dealer delta shifts as IV moves — where a vol spike forces the most hedging.', Component: VannaExposureSection },
  { key: 'charm', label: 'Charm', glyph: 'C', caption: 'How dealer delta shifts purely from time decay — accelerates sharply into expiry.', Component: CharmExposureSection },
]

const TABS = GREEKS.map(({ key, label, glyph }) => ({ key, label, glyph }))
const STORE_KEY = 'leverage_dealer_greek_tab'

export default function DealerGreeksWorkspace() {
  const [active, setActive] = useWorkspaceTab(STORE_KEY, 'gamma')
  const current = GREEKS.find(g => g.key === active) || GREEKS[0]
  const Active = current.Component

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '0.6rem' }}>
      <div className="glass-panel panel panel--tight">
        {/* No "Dealer Greeks" label here — this always renders as the
            content of DealerIntelligenceWorkspace's own "Dealer Greeks"
            outer tab now, so repeating the name immediately below it would
            be the exact kind of duplicated label the platform-wide header
            cleanup (trimming redundant "— {symbol}" suffixes) was about. */}
        <WorkspaceTabs tabs={TABS} active={active} onChange={setActive} ariaLabel="Dealer Greek" variant="nested" />
        <div style={{ fontSize: 'var(--type-micro)', color: '#94A3B8', marginTop: '0.5rem', lineHeight: 1.4 }}>
          {current.caption}
        </div>
      </div>

      <Active />
    </div>
  )
}
