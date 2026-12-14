import { useState } from "react"
import { toast } from "sonner"
import { FilterMulti, FilterSelect, PillTabs } from "@/components/tv/controls"
import { Button } from "@/components/ui/button"
import { int } from "@/lib/format"
import { useOptions } from "@/options/context"
import { atmOf } from "./math"
import { comboKey, comboLabel, parseCombo } from "./straddle"

export const MAX_COMBOS = 6

export type Mode = "straddle" | "strangle"

/** Strike / width choosers plus "any call with any put". `selected` holds "ce:pe" keys. */
export function ComboPicker({ mode, onMode, selected, onChange }: { mode: Mode; onMode: (m: Mode) => void; selected: string[]; onChange: (v: string[]) => void }) {
  const { u, chain } = useOptions()
  const atm = atmOf(u)
  const strikes = chain.map((r) => r.strike)
  const [ce, setCe] = useState(String(atm + 4 * u.step))
  const [pe, setPe] = useState(String(atm - 4 * u.step))

  const base =
    mode === "straddle"
      ? strikes.filter((s) => Math.abs(s - atm) <= 8 * u.step).map((s) => ({ value: `${s}:${s}`, label: int(s), hint: s === atm ? "ATM" : undefined }))
      : [1, 2, 3, 4, 5, 6, 8].map((w) => ({ value: `${atm + w * u.step}:${atm - w * u.step}`, label: `±${w * u.step} pts`, hint: `${atm + w * u.step} / ${atm - w * u.step}` }))
  // Custom pairs and strikes added elsewhere still need a row so they can be unticked.
  const options = [...base, ...selected.filter((k) => !base.some((o) => o.value === k)).map((k) => ({ value: k, label: comboLabel(parseCombo(k)), hint: "custom" }))]

  const change = (next: string[]) => {
    if (next.length > MAX_COMBOS) {
      toast.error(`Compare up to ${MAX_COMBOS} at a time.`)
      next = next.slice(0, MAX_COMBOS)
    }
    onChange(next)
  }

  const add = (key: string) => {
    if (selected.includes(key)) toast("Already on the chart")
    else change([...selected, key])
  }

  const strikeOptions = strikes.map((s) => ({ value: String(s), label: int(s), hint: s === atm ? "ATM" : undefined }))

  return (
    <div className="flex flex-nowrap items-center gap-2">
      <PillTabs<Mode>
        size="sm"
        label="Straddle or strangle"
        value={mode}
        onChange={onMode}
        options={[
          { value: "straddle", label: "Straddle" },
          { value: "strangle", label: "Strangle" },
        ]}
      />
      <FilterMulti
        label={mode === "straddle" ? "Strikes (same for call and put)" : "Distance from today's level"}
        values={selected}
        onChange={change}
        options={options}
        summary={`${mode === "straddle" ? "Strikes" : "Widths"}: ${selected.length}`}
        min={0}
      />
      {mode === "strangle" && (
        <>
          <FilterSelect label="Call strike" prefix="Call" value={ce} onChange={setCe} options={strikeOptions} />
          <FilterSelect label="Put strike" prefix="Put" value={pe} onChange={setPe} options={strikeOptions} />
          <Button variant="outline" size="sm" onClick={() => add(comboKey({ ce: Number(ce), pe: Number(pe) }))}>
            Add pair
          </Button>
        </>
      )}
      {mode === "straddle" && (
        <Button variant="outline" size="sm" onClick={() => add(`${atm}:${atm}`)}>
          Add at-the-money
        </Button>
      )}
    </div>
  )
}
