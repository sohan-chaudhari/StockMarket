import { useMemo } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Link, useNavigate } from 'react-router-dom'
import { listFunds } from '../../api/funds'
import { Panel, Button, SkeletonLoader, EmptyState, Badge } from '../ui'
import { tierVariant, tierShort } from '../../lib/tier'
import { formatCroresNumber } from '../../lib/format'
import { normalizeFundName } from '../../lib/screenerVariants'

/**
 * SimilarFunds — the closest same-category alternatives, ranked by the certified
 * tier score. Uses the list endpoint (canonical `categories`) and sorts client
 * side because the tier is attached after the query. Never invents a fund: the
 * list is whatever the API returns for this canonical category.
 */
const pct = (v) => (v == null ? '—' : `${(Number(v) * 100).toFixed(1)}%`)

export default function SimilarFunds({ schemeCode, categoryKey, categoryLabel }) {
  const navigate = useNavigate()
  /* The fetch depends only on the CATEGORY, so that is the cache key - which means moving between
     two funds in the same category reuses one cached list instead of re-requesting 300 rows each
     time. `schemeCode` only affects the VIEW (excluding the current fund), so that filtering and
     the Direct-preference de-duplication happen in a memo over the cached data. */
  const similarQuery = useQuery({
    queryKey: ['similar-funds', categoryKey],
    enabled: Boolean(categoryKey),
    staleTime: 10 * 60 * 1000,
    queryFn: async () => (await listFunds({
      categories: categoryKey, lean: 1, per_page: 300,
    })).data?.funds || [],
  })

  const rows = useMemo(() => {
    if (!categoryKey) return []
    if (!similarQuery.data) return null
    const funds = similarQuery.data.filter(
      (f) => String(f.scheme_code) !== String(schemeCode),
    )
    // One row per fund (Direct preferred) — the raw list carries Direct + Regular, which used to
    // surface the same AMC/fund twice with different AUM.
    const best = new Map()
    const isDirect = (f) => f.is_direct === true || /direct/i.test(String(f.plan_type || ''))
    for (const f of funds) {
      const key = normalizeFundName(f.scheme_name)
      const cur = best.get(key)
      const better = !cur
        || (isDirect(f) && !isDirect(cur))
        || (isDirect(f) === isDirect(cur) && Number(f.tier_score ?? -1) > Number(cur.tier_score ?? -1))
      if (better) best.set(key, f)
    }
    return [...best.values()]
      .sort((a, b) => Number(b.tier_score ?? -1) - Number(a.tier_score ?? -1))
      .slice(0, 5)
  }, [similarQuery.data, schemeCode, categoryKey])

  const title = categoryLabel ? `Similar funds · ${categoryLabel}` : 'Similar funds'

  if (categoryKey && rows !== null && rows.length === 0) {
    return (
      <Panel title={title}>
        <EmptyState title="No comparable funds" reason="This scheme's canonical category has no other active funds." />
      </Panel>
    )
  }

  return (
    <Panel
      title={title}
      subtitle="Same canonical category · ranked by certified tier score"
      action={
        <span className="flex items-center gap-2">
          {rows?.[0] && (
            <Button
              variant="ghost"
              size="sm"
              onClick={() => navigate(`/compare?codes=${schemeCode},${rows[0].scheme_code}`)}
            >
              Compare top match
            </Button>
          )}
        </span>
      }
    >
      {rows === null ? (
        <SkeletonLoader lines={5} />
      ) : (
        <div className="overflow-x-auto">
          <table className="matrix-table" aria-label="Similar funds in the same category">
            <caption className="sr-only">Closest same-category alternatives, ranked by tier score</caption>
            <thead>
              <tr>
                <th scope="col">Fund</th>
                <th scope="col">Plan</th>
                <th scope="col">Tier</th>
                <th scope="col" style={{ textAlign: 'right' }}>Tier Score</th>
                <th scope="col" style={{ textAlign: 'right' }}>3Y CAGR</th>
                <th scope="col" style={{ textAlign: 'right' }}>TER</th>
                <th scope="col" style={{ textAlign: 'right' }}>AUM (₹ Cr)</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((f) => (
                <tr key={f.scheme_code}>
                  <td className="truncate">
                    <Link to={`/funds/${f.scheme_code}`} className="font-medium text-[#E5E7EB] no-underline hover:text-[#7BA8D0]">
                      {f.scheme_name}
                    </Link>
                    <div className="truncate text-[0.7rem] text-[#8A9CB5]">{f.amc_short_name || '—'}</div>
                  </td>
                  <td className="text-[#94A3B8]">{f.plan_type || (f.is_direct === true ? 'Direct' : f.is_direct === false ? 'Regular' : '—')}</td>
                  <td>
                    {(f.tier_display || f.tier)
                      ? <Badge variant={tierVariant(f.tier_display || f.tier)}>{tierShort(f.tier_display || f.tier)}</Badge>
                      : <span className="text-[#8A9CB5]">—</span>}
                  </td>
                  <td className="num text-right">{f.tier_score != null ? Number(f.tier_score).toFixed(1) : <span className="text-[#8A9CB5]">—</span>}</td>
                  <td className="num text-right" style={{ color: f.cagr_3y == null ? undefined : (f.cagr_3y >= 0 ? undefined : '#E89191') }}>{pct(f.cagr_3y)}</td>
                  <td className="num text-right text-[#94A3B8]">{f.ter_percent != null ? `${Number(f.ter_percent).toFixed(2)}%` : '—'}</td>
                  <td className="num text-right text-[#94A3B8]">{f.aum_crores != null ? formatCroresNumber(f.aum_crores) : '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <p className="mt-2 text-[0.7rem] leading-relaxed text-[#8A9CB5]">
        Alternatives are the highest-tier peers in the same canonical category — not a recommendation, and
        not adjusted for your holdings or risk profile.
      </p>
    </Panel>
  )
}
