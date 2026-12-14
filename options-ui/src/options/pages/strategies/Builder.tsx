import { useKept } from "@/options/shared/useKept"
import { useEffect, useState } from "react"
import { Plus, SlidersHorizontal } from "lucide-react"
import { toast } from "sonner"
import { PillTabs } from "@/components/tv/controls"
import { Button } from "@/components/ui/button"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { useOptions } from "@/options/context"
import { addHedge, multiplierOf, reprice, setMultiplier, shiftLegs, widenLegs } from "./legOps"
import { LegsTable } from "./LegsTable"
import { analyze, atmOf, legsFromTemplate, newLegId, type BuilderLeg } from "./math"
import { PayoffPanel, type WhatIf } from "./PayoffPanel"
import { StrategyPicker } from "./StrategyPicker"
import { setBuilderName, useBuilderName } from "./store"
import { TEMPLATES } from "./templates"
import { PaperTrade, SaveDraft } from "./TradeDialogs"

/** Defined risk, so the chart is never empty on first open. */
const STARTER = TEMPLATES.find((t) => t.name === "Bull Call Spread")!

/** Index + expiry the user cleared on purpose; the starter is not put back there. Module-level so it survives tab switches. */
let clearedScope = ""

function Group({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div role="group" aria-label={label} className="flex flex-col gap-1.5">
      <span className="t-micro">{label}</span>
      <div className="flex items-center gap-1.5">{children}</div>
    </div>
  )
}

/** `compact` = inside the side panel: narrower legs column. */
export function Builder({ compact = false }: { compact?: boolean }) {
  const { u, expiry, legs: shared, setLegs: setSharedLegs } = useOptions()
  const legs = shared as BuilderLeg[]
  const name = useBuilderName()
  const [whatIf, setWhatIf] = useState<WhatIf>({ day: 0, move: 0, iv: 0 })
  const scope = `${u.symbol}|${expiry.id}`

  // Clearing the last leg (or Clear all) is a deliberate empty state, so it must not reload the starter.
  const setLegs = (next: BuilderLeg[]) => {
    if (next.length === 0) clearedScope = scope
    setSharedLegs(next)
  }

  // Changing index or expiry empties the legs in the provider; put the starter back unless the user cleared this scope.
  useEffect(() => {
    if (legs.length > 0) return
    if (clearedScope === scope) {
      if (name) setBuilderName("")
      return
    }
    setSharedLegs(legsFromTemplate(STARTER, u, expiry))
    setBuilderName(STARTER.name)
  }, [legs.length, scope, name, u, expiry, setSharedLegs])

  const active = legs.filter((l) => !l.off)
  const analysis = analyze(active, u, expiry)
  const safeWhatIf = { ...whatIf, day: Math.min(whatIf.day, analysis.horizon) }
  const multiplier = multiplierOf(legs)
  const [legsW, setLegsW] = useKept<number>("builder.legsW", compact ? 372 : 400)

  const apply = (res: { legs: BuilderLeg[] } | { error: string }) => {
    if ("error" in res) toast.error(res.error)
    else setLegs(res.legs)
  }

  const addLeg = () => {
    const blank: BuilderLeg = { id: newLegId(), side: "BUY", type: "CE", strike: atmOf(u), lots: 1, price: 0, expiryId: expiry.id }
    setLegs([...legs, reprice(blank, u, expiry)])
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-auto @[760px]:flex-row @[760px]:overflow-hidden">
      <aside style={{ ["--legs-w" as string]: `${legsW}px` }} className="flex min-w-0 flex-col pt-2 @[760px]:h-full @[760px]:min-h-0 @[760px]:w-[var(--legs-w)] @[760px]:shrink-0 @[760px]:overflow-hidden @[760px]:pr-2">
        <div className="shrink-0">
          <StrategyPicker
            active={legs.length ? name : ""}
            onPick={(t) => {
              setLegs(legsFromTemplate(t, u, expiry))
              setBuilderName(t.name)
              setWhatIf({ day: 0, move: 0, iv: 0 })
            }}
          />
        </div>

        <div className="mt-1.5 flex shrink-0 items-center gap-1.5 border-b border-border pb-1.5">
          <Popover>
            <PopoverTrigger asChild>
              <Button variant="outline" size="xs">
                <SlidersHorizontal /> Adjust
              </Button>
            </PopoverTrigger>
            <PopoverContent align="start" className="z-[100] w-72 gap-3">
              <p className="t-micro">Change every leg at once.</p>
              <Group label={`Shift strikes by ${u.step}`}>
                <Button variant="outline" size="sm" className="ui-mono" aria-label={`Move every strike down ${u.step}`} onClick={() => apply(shiftLegs(legs, -1, u, expiry))}>
                  −{u.step}
                </Button>
                <Button variant="outline" size="sm" className="ui-mono" aria-label={`Move every strike up ${u.step}`} onClick={() => apply(shiftLegs(legs, 1, u, expiry))}>
                  +{u.step}
                </Button>
              </Group>
              <Group label="Width">
                <Button variant="outline" size="sm" disabled={legs.length < 2} onClick={() => apply(widenLegs(legs, -1, u, expiry))}>
                  Narrow
                </Button>
                <Button variant="outline" size="sm" disabled={legs.length < 2} onClick={() => apply(widenLegs(legs, 1, u, expiry))}>
                  Widen
                </Button>
              </Group>
              <Group label="Multiply lots">
                <PillTabs
                  size="sm"
                  label="Lot multiplier"
                  value={String(multiplier)}
                  onChange={(m) => setLegs(setMultiplier(legs, Number(m)))}
                  options={[1, 2, 3, 5].map((m) => ({ value: String(m), label: `${m}×` }))}
                />
              </Group>
              <Button variant="outline" size="sm" className="justify-self-start" onClick={() => apply(addHedge(legs, u, expiry))} title="Buy protection further out">
                Add hedge
              </Button>
            </PopoverContent>
          </Popover>
          <Button variant="outline" size="xs" onClick={addLeg}>
            <Plus /> Add leg
          </Button>
          <span className="flex-1" />
          <Button variant="ghost" size="xs" disabled={legs.length === 0} onClick={() => setLegs([])}>
            Clear all
          </Button>
        </div>

        <div className="ov-pane min-h-0 flex-1 py-1">
          <LegsTable legs={legs} onChange={setLegs} />
        </div>

        <div className="flex shrink-0 items-center justify-end gap-1.5 border-t border-border py-1.5">
          <PaperTrade legs={active} analysis={analysis} />
          <SaveDraft legs={legs} />
        </div>
      </aside>

      <div
        role="separator"
        aria-orientation="vertical"
        aria-label="Drag to resize the legs and chart"
        aria-valuenow={legsW}
        tabIndex={0}
        onPointerDown={(e) => {
          const startX = e.clientX
          const start = legsW
          const move = (ev: PointerEvent) => setLegsW(Math.min(620, Math.max(330, start + ev.clientX - startX)))
          const up = () => {
            window.removeEventListener("pointermove", move)
            window.removeEventListener("pointerup", up)
            document.body.style.cursor = ""
          }
          document.body.style.cursor = "col-resize"
          window.addEventListener("pointermove", move)
          window.addEventListener("pointerup", up)
        }}
        onKeyDown={(e) => {
          if (e.key === "ArrowLeft") setLegsW((w) => Math.max(330, w - 16))
          if (e.key === "ArrowRight") setLegsW((w) => Math.min(620, w + 16))
        }}
        className="group relative hidden w-2 shrink-0 cursor-col-resize @[760px]:block"
      >
        <span className="absolute inset-y-0 left-1/2 w-px -translate-x-1/2 bg-border transition-colors group-hover:w-0.5 group-hover:bg-[var(--brand-highlight)] group-focus-visible:bg-[var(--brand-highlight)]" />
      </div>

      <div className="flex min-h-[420px] min-w-0 flex-1 flex-col pt-2 @[760px]:min-h-0 @[760px]:pl-2">
        {active.length === 0 ? (
          <p className="t-body py-8 text-center text-secondary-text">
            {legs.length === 0 ? "Pick a strategy on the left to see what it can make or lose." : "Switch on at least one leg to see the profit and loss."}
          </p>
        ) : (
          <PayoffPanel legs={active} analysis={analysis} whatIf={safeWhatIf} setWhatIf={setWhatIf} />
        )}
      </div>
    </div>
  )
}
