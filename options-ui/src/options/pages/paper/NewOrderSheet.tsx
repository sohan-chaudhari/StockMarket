import { useMemo, useState, type FormEvent } from "react"
import { toast } from "sonner"
import { FilterSelect, PillTabs } from "@/components/tv/controls"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet"
import { EXPIRIES, UNDERLYINGS, buildChain, type OptType } from "@/data/mock"
import { expiryFor, isLiveFeed, liveChain } from "@/data/live"
import { placeOptionOrder, portfolioBalance, portfolioSignedIn } from "@/data/portfolio"
import { inr, num } from "@/lib/format"
import { useOptions } from "@/options/context"
import { orderError } from "@/options/shared/orders"
import { Term } from "@/options/Term"
import { account } from "./derive"
import { NIFTY_LOT, NOW } from "./data"
import { StrikePicker } from "./StrikePicker"
import { nextId, setPaper, usePaper } from "./store"

// Paper trading runs on NIFTY only for now.
const NIFTY = UNDERLYINGS.find((u) => u.symbol === "NIFTY")!

export function NewOrderSheet({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent className="z-[100] gap-0 data-[side=right]:w-full data-[side=right]:sm:max-w-[440px]">
        <SheetHeader className="border-b border-border">
          <SheetTitle className="t-h2">New paper order</SheetTitle>
          <SheetDescription>
            {isLiveFeed()
              ? "Practice money only. Goes into your LEVERAGE portfolio and fills at the live price (09:15–15:30 IST)."
              : "Practice money only. Market is closed, so prices are the last traded ones."}
          </SheetDescription>
        </SheetHeader>
        <OrderForm onDone={() => onOpenChange(false)} />
      </SheetContent>
    </Sheet>
  )
}

function OrderForm({ onDone }: { onDone: () => void }) {
  const { expiry, positions, setPositions } = useOptions()
  const state = usePaper()
  const [kind, setKind] = useState<"MARKET" | "LIMIT">("MARKET")
  const [expiryId, setExpiryId] = useState(expiry.id)
  const [strike, setStrike] = useState("")
  const [type, setType] = useState<OptType>("CE")
  const [lots, setLots] = useState("1")
  /** null = follow the suggestion; a string is what the user typed. */
  const [typedLimit, setLimit] = useState<string | null>(null)
  const [typedSl, setSl] = useState<string | null>(null)
  const [typedTp, setTp] = useState<string | null>(null)
  const [error, setError] = useState("")

  const exp = expiryFor(expiryId)
  const chain = useMemo(() => liveChain(NIFTY.symbol, exp.id) ?? buildChain(NIFTY, exp), [exp])
  const row = chain.find((r) => r.strike === Number(strike))
  const ltp = row ? (type === "CE" ? row.ce.ltp : row.pe.ltp) : null
  const limit = typedLimit ?? (ltp ? ltp.toFixed(2) : "")
  const price = kind === "MARKET" ? ltp : Number(limit) || null
  // Suggested stop and target come from the backup percentages in Auto-trade settings.
  const suggested = (pct: number) => (price ? (price * (1 + pct / 100)).toFixed(2) : "")
  const sl = typedSl ?? suggested(-state.config.default_sl_pct)
  const tp = typedTp ?? suggested(state.config.default_tp_pct)
  // Live: the real NIFTY lot size and the real cash of the site paper account.
  const live = isLiveFeed()
  const lot = live ? NIFTY.lotSize : NIFTY_LOT
  const cost = price && Number(lots) > 0 ? price * Number(lots) * lot : null
  const available = live ? (portfolioBalance() ?? 0) : account(positions, state.closed).available

  /** A different contract has a different price, so typed prices no longer apply. */
  const resetPrices = () => {
    setLimit(null)
    setSl(null)
    setTp(null)
    setError("")
  }
  const pick = (k: number, t: OptType) => {
    setStrike(String(k))
    setType(t)
    resetPrices()
  }

  const submit = (e: FormEvent) => {
    e.preventDefault()
    const n = Number(lots)
    if (!strike) return setError("Pick a strike from the list, or type one.")
    if (!row || ltp == null) return setError(`Strike ${strike} is not in the list. Use a step of ${NIFTY.step}.`)
    const l = Number(limit)
    if (kind === "LIMIT" && !(l > 0)) return setError("Enter a limit price above 0.")
    const s = Number(sl)
    const t = Number(tp)
    const contract = `NIFTY ${exp.label.split(", ")[1]} ${row.strike} ${type}`
    const fills = kind === "MARKET" || l >= ltp
    if (live) {
      // Into OUR paper portfolio: the backend checks lots, balance and market hours and
      // fills at its own price for the contract (the shown price is a preview).
      if (portfolioSignedIn() !== true) return setError("Sign in to trade. Option trades go into your LEVERAGE paper portfolio.")
      if (!(n >= 1)) return setError("Enter at least 1 lot.")
      setError("")
      placeOptionOrder({ underlying: "NIFTY", expiryIso: exp.id, strike: row.strike, type, side: "BUY", lots: n, lotSize: lot, sl: s, tp: t, limit: kind === "LIMIT" ? l : null, previewPrice: ltp })
        .then((r) => {
          toast.success(r?.is_pending ? "Limit order placed" : "Order filled", { description: `${contract} · in your portfolio` })
          onDone()
        })
        .catch((err: Error) => setError(err.message))
      return
    }
    const problem = orderError({ contract, lots: n, lotSize: NIFTY_LOT, price: fills ? ltp : l, sl: s, tp: t, positions, closed: state.closed, maxPositions: state.config.max_concurrent_orders })
    if (problem) return setError(problem)

    if (fills) {
      const id = nextId("p")
      setPaper((st) => ({
        meta: {
          ...st.meta,
          [id]: {
            source: "MANUAL",
            openedAt: NOW,
            trailing: false,
            events: [
              { at: NOW, kind: "order", title: `You placed a ${kind.toLowerCase()} order`, detail: contract },
              { at: NOW, kind: "fill", title: "Filled", detail: `Bought ${n * NIFTY_LOT} at ₹${num(ltp)}.` },
            ],
          },
        },
      }))
      setPositions((prev) => [...prev, { id, contract, side: "BUY", lots: n, lotSize: NIFTY_LOT, entry: ltp, ltp, sl: s, tp: t }])
      toast.success("Order filled", { description: `${contract} at ₹${num(ltp)}` })
    } else {
      const id = nextId("o")
      setPaper((st) => ({
        pending: [
          ...st.pending,
          { id, contract, status: "pending", source: "MANUAL", lots: n, lotSize: NIFTY_LOT, limit: l, last: ltp, sl: s, tp: t, placedAt: NOW, note: "Fills when the price falls to your limit." },
        ],
      }))
      toast.success("Limit order placed", { description: `${contract} · waiting for ₹${num(l)}` })
    }
    onDone()
  }

  const priceInput = (id: string, label: string, value: string, set: (v: string) => void, placeholder: string) => (
    <label className="flex min-w-0 flex-col gap-1.5" htmlFor={id}>
      <span className="t-micro">{label}</span>
      <Input id={id} className="ui-mono" inputMode="decimal" placeholder={placeholder} value={value} onChange={(e) => set(e.target.value)} />
    </label>
  )

  return (
    <form onSubmit={submit} className="flex min-h-0 flex-1 flex-col" noValidate>
      <div className="ui-scroll flex-1 space-y-4 overflow-y-auto p-4">
        <PillTabs
          size="sm"
          label="Order type"
          value={kind}
          onChange={(k) => {
            setKind(k)
            setError("")
          }}
          options={[
            { value: "MARKET", label: "Market (fill now)" },
            { value: "LIMIT", label: "Limit (my price)" },
          ]}
        />
        <div className="flex flex-wrap items-center gap-2">
          <FilterSelect label="Index" value="NIFTY" onChange={() => {}} options={[{ value: "NIFTY", label: "NIFTY" }]} />
          <FilterSelect
            label="Expiry"
            prefix="Expiry"
            value={expiryId}
            onChange={(id) => {
              setExpiryId(id)
              resetPrices()
            }}
            options={EXPIRIES.map((e) => ({ value: e.id, label: e.label, hint: `${e.days} days` }))}
          />
        </div>

        <StrikePicker chain={chain} spot={NIFTY.spot} strike={strike ? Number(strike) : null} type={type} onPick={pick} />

        <div className="grid grid-cols-[1fr_1fr_auto] items-end gap-3">
          {priceInput("order-strike", "Strike", strike, (v) => {
            setStrike(v.replace(/\D/g, ""))
            resetPrices()
          }, "e.g. 24700")}
          <label className="flex min-w-0 flex-col gap-1.5" htmlFor="order-lots">
            <span className="t-micro">
              Lots (<Term k="Lot size">{`1 = ${lot}`}</Term>)
            </span>
            <Input id="order-lots" className="ui-mono" type="number" min={1} max={50} value={lots} onChange={(e) => setLots(e.target.value)} />
          </label>
          <PillTabs
            size="sm"
            label="Call or put"
            value={type}
            onChange={(v) => {
              setType(v)
              resetPrices()
            }}
            options={[
              { value: "CE", label: "Call" },
              { value: "PE", label: "Put" },
            ]}
          />
        </div>

        <div className="border-t border-border pt-3">
          <div className={kind === "LIMIT" ? "grid grid-cols-3 gap-3" : "grid grid-cols-2 gap-3"}>
            {kind === "LIMIT" && priceInput("order-limit", "Limit price ₹", limit, setLimit, "Entry")}
            {priceInput("order-sl", "Stop-loss ₹", sl, setSl, "Required")}
            {priceInput("order-tp", "Target ₹", tp, setTp, "Required")}
          </div>
          <p className="t-micro mt-2 font-normal">
            {kind === "LIMIT" ? "The order fills when the price is at or below your limit. If it already is, it fills now. " : ""}Every order needs a stop-loss and a target.
          </p>
        </div>
      </div>

      <div className="border-t border-border p-4">
        <dl className="mb-3 flex flex-wrap justify-between gap-2">
          <div>
            <dt className="t-micro">Approx. cost</dt>
            <dd className="ui-mono text-[15px] font-semibold">{cost ? inr(cost, 0) : "—"}</dd>
          </div>
          <div className="text-right">
            <dt className="t-micro">Available</dt>
            <dd className="ui-mono text-[15px] font-semibold">{inr(available, 0)}</dd>
          </div>
        </dl>
        {error && (
          <p role="alert" className="t-micro ui-text-red mb-3">
            {error}
          </p>
        )}
        <div className="flex gap-2">
          <Button type="submit" variant="buy" size="lg" className="flex-1">
            {kind === "MARKET" ? "Buy at market" : "Place limit order"}
          </Button>
          <Button type="button" variant="outline" size="lg" onClick={onDone}>
            Cancel
          </Button>
        </div>
        <p className="t-micro mt-2 font-normal">Manual paper orders are buys.</p>
      </div>
    </form>
  )
}
