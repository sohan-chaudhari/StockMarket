import { inr, int, num, pct, signedInr } from "@/lib/format"
import { cn } from "@/lib/utils"
import { useOptions } from "@/options/context"
import type { Signal } from "../today/data"

const trendWord = (adx: number) => (adx >= 40 ? "very strong trend" : adx >= 25 ? "trending" : adx >= 18 ? "weak trend" : "no clear trend (range)")

/** "Why?" for one model call: what the score is made of, why each level sits where it does, and the risk in rupees. */
export function CallWhy({ signal, strong }: { signal: Signal; strong: number }) {
  const { u } = useOptions()
  const total = signal.pillars.reduce((s, p) => s + p.max, 0) || 100
  const isTrade = signal.call !== "WAIT" && signal.stop
  const up = signal.call === "BUY CALL"
  const word = signal.score >= strong ? "Strong" : signal.score >= strong - 15 ? "Fair" : "Weak"
  const tone = signal.score >= strong ? "var(--market-green)" : signal.score >= strong - 15 ? "var(--status-warning)" : "var(--text-secondary)"
  const lot = u.lotSize
  const risk = isTrade ? (signal.entry - signal.stop!.premium) * lot : 0

  return (
    <div className="flex flex-col gap-4 text-[12px]">
      {/* verdict */}
      <section className="flex items-center gap-3">
        <div className="relative grid size-14 shrink-0 place-items-center rounded-full" style={{ background: `conic-gradient(${tone} ${signal.score * 3.6}deg, var(--bg-elevated) 0)` }}>
          <div className="grid size-11 place-items-center rounded-full bg-background">
            <span className="ui-mono text-[15px] font-semibold">{signal.score}</span>
          </div>
        </div>
        <div className="min-w-0">
          <p className="text-[14px] font-semibold">
            <span className={up ? "text-up" : signal.call === "WAIT" ? "text-secondary-text" : "text-down"}>{signal.call}</span>
            {signal.type && <span className="ui-mono"> · {int(signal.strike)} {signal.type}</span>}
          </p>
          <p className="text-secondary-text">
            Confidence <b style={{ color: tone }}>{word}</b> ({signal.score}/100). Auto-trade acts from <span className="ui-mono">{strong}</span>. Made {signal.when}{signal.spotAt > 0 && <> with {u.symbol} at <span className="ui-mono">{num(signal.spotAt)}</span></>}.
          </p>
        </div>
      </section>

      {/* score breakdown */}
      <section>
        <h3 className="mb-1.5 text-[12px] font-semibold">What the score is made of</h3>
        <ul className="flex flex-col gap-2">
          {signal.pillars.map((p) => {
            const share = p.max ? p.score / p.max : 0
            return (
              <li key={p.label}>
                <div className="flex items-baseline justify-between gap-2">
                  <span className="font-medium">{p.label}</span>
                  <span className="ui-mono text-secondary-text">
                    <b className="text-foreground">{num(p.score, 0)}</b>/{p.max}
                  </span>
                </div>
                <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-[var(--bg-elevated)]">
                  <div className="h-full rounded-full" style={{ width: `${Math.max(2, share * 100)}%`, background: share >= 0.66 ? "var(--market-green)" : share >= 0.33 ? "var(--status-warning)" : "var(--text-secondary)" }} />
                </div>
                <p className="mt-0.5 text-[11px] text-secondary-text">{p.why}</p>
              </li>
            )
          })}
        </ul>
        <p className="mt-2 text-[11px] text-secondary-text">
          Pillars add up to {num(signal.pillars.reduce((s, p) => s + p.score, 0), 0)} of {total}. Trend strength (ADX) <span className="ui-mono text-foreground">{num(signal.adx, 0)}</span> — {trendWord(signal.adx)}.
        </p>
      </section>

      {/* plan with reasons */}
      {isTrade && (
        <section>
          <h3 className="mb-1.5 text-[12px] font-semibold">Why each level sits where it does</h3>
          <table className="w-full border-collapse" aria-label="Targets and stop-loss with reasons">
            <thead>
              <tr className="h-6 border-b border-border text-[11px] text-secondary-text">
                <th className="text-left font-medium">Level</th>
                <th className="text-right font-medium">Option ₹</th>
                <th className="text-right font-medium">{u.symbol}</th>
                <th className="text-right font-medium">1 lot</th>
              </tr>
            </thead>
            <tbody>
              {[...signal.targets]
                .map((t, i) => ({ t, i }))
                .reverse()
                .map(({ t, i }) => {
                  const gain = (t.premium - signal.entry) * lot
                  return (
                    <Row
                      key={i}
                      label={`Target ${i + 1}${i < signal.targetsHit ? " ✓" : ""}`}
                      why={`${t.why} · reward ${num(gain / Math.max(1, risk), 1)}× the risk`}
                      premium={t.premium}
                      index={t.index}
                      money={signedInr(gain, 0)}
                      tone="up"
                    />
                  )
                })}
              <Row label="Entry" why={`Option price when the call was made (${pct(((signal.now - signal.entry) / signal.entry) * 100, 1)} since)`} premium={signal.entry} index={signal.spotAt} money={inr(signal.entry * lot, 0)} />
              <Row label="Stop-loss" why={signal.stop!.why} premium={signal.stop!.premium} index={signal.stop!.index} money={signedInr(-risk, 0)} tone="down" />
            </tbody>
          </table>
        </section>
      )}

      {/* what cancels it */}
      {isTrade && (
        <section className="rounded-[6px] border border-border bg-[var(--bg-muted)] p-2.5">
          <h3 className="mb-1 text-[12px] font-semibold">What would cancel this call</h3>
          <ul className="list-disc space-y-0.5 pl-4 text-secondary-text">
            <li>
              {u.symbol} {up ? "falls below" : "rises above"} <span className="ui-mono text-foreground">{int(signal.stop!.index)}</span> (stop-loss) — the idea is wrong.
            </li>
            <li>The score drops well below {strong}, or the model flips to the other side.</li>
            <li>No target by 15:00 IST — open calls are closed before the end of the day.</li>
          </ul>
        </section>
      )}
    </div>
  )
}

function Row({ label, why, premium, index, money, tone }: { label: string; why: string; premium: number; index: number; money: string; tone?: "up" | "down" }) {
  return (
    <>
      <tr className="h-6">
        <td className={cn("font-medium", tone === "up" && "text-up", tone === "down" && "text-down")}>{label}</td>
        <td className="ui-mono text-right">{num(premium)}</td>
        <td className="ui-mono text-right text-secondary-text">{int(index)}</td>
        <td className={cn("ui-mono text-right", tone === "up" && "text-up", tone === "down" && "text-down")}>{money}</td>
      </tr>
      <tr className="border-b border-border">
        <td colSpan={4} className="pb-1 text-[11px] text-secondary-text">
          {why}
        </td>
      </tr>
    </>
  )
}
