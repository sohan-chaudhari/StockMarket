
/**
 * OverallRankingBars — the weighted composite score per fund as fund-coloured
 * bars on a fixed 0–100 axis, with the score at the right. Funds keep the same
 * colour they have everywhere else on the page.
 */
export default function OverallRankingBars({ funds = [], scores = {}, winner }) {
  const rows = funds
    .map(f => ({ ...f, score: scores?.[f.scheme_code] ?? scores?.[String(f.scheme_code)] ?? null }))
    .sort((a, b) => (b.score ?? -1) - (a.score ?? -1))

  if (!rows.length) return null

  return (
    <div className="space-y-3">
      {rows.map(f => {
        const v = f.score
        const isWinner = winner != null && String(winner) === String(f.scheme_code)
        return (
          <div key={f.scheme_code}>
            <div className="mb-1 flex items-baseline justify-between gap-2">
              <span className="truncate text-[0.75rem] font-medium" style={{ color: f.color }} title={f.scheme_name}>
                {f.scheme_name}
              </span>
              <span className="num shrink-0 text-[0.8rem] font-semibold" style={{ color: f.color }}>
                {v == null ? '—' : Number(v).toFixed(0)}
                {isWinner && <span className="ml-1 text-[0.65rem]">★</span>}
              </span>
            </div>
            <div className="relative h-2.5 overflow-hidden rounded-full" style={{ background: 'rgba(148,163,184,0.08)' }}>
              <span
                className="absolute inset-y-0 left-0 rounded-full"
                style={{ width: `${Math.max(0, Math.min(100, v ?? 0))}%`, background: f.color }}
              />
            </div>
          </div>
        )
      })}
      <div className="flex items-center justify-between px-0.5 text-[0.6rem] text-[#8A9CB5]">
        <span>0</span>
        <span>Normalized score / 100</span>
        <span>100</span>
      </div>
      <p className="text-[0.65rem] text-[#8A9CB5]">
        Weighted composite across the compared dimensions · higher is better.
      </p>
    </div>
  )
}
