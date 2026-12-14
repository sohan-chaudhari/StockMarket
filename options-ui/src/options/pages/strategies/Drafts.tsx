import { useState } from "react"
import { PillTabs } from "@/components/tv/controls"
import { Button } from "@/components/ui/button"
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyTitle } from "@/components/ui/empty"
import { UNDERLYINGS } from "@/data/mock"
import { useOptions } from "@/options/context"
import { DraftRow } from "./DraftRow"
import { useDrafts } from "./store"

// index filter is built per render: the index list is live (FINNIFTY has no options data)
const filters = () => ["All", ...UNDERLYINGS.map((u) => u.symbol)]

export function Drafts() {
  const { go } = useOptions()
  const drafts = useDrafts()
  const [filter, setFilter] = useState("All")
  const visible = filter === "All" ? drafts : drafts.filter((d) => d.symbol === filter)

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex shrink-0 items-center gap-3 border-b border-border pb-2">
        <PillTabs size="sm" label="Filter drafts by index" value={filter} onChange={setFilter} options={filters().map((f) => ({ value: f, label: f }))} />
        <span className="t-micro ml-auto whitespace-nowrap">
          <span className="ui-mono text-foreground">{visible.length}</span> saved on this device
        </span>
      </div>
      {visible.length === 0 ? (
        <Empty className="flex-1">
          <EmptyHeader>
            <EmptyTitle>{drafts.length ? `No ${filter} drafts` : "No drafts yet"}</EmptyTitle>
            <EmptyDescription>Build a strategy and press Save draft to keep it here.</EmptyDescription>
          </EmptyHeader>
          <EmptyContent>
            <Button onClick={() => go("strategies", "build")}>Open the builder</Button>
          </EmptyContent>
        </Empty>
      ) : (
        <ul className="ov-pane min-h-0 flex-1 pr-1">
          {visible.map((d) => (
            <DraftRow key={d.id} draft={d} />
          ))}
        </ul>
      )}
    </div>
  )
}
