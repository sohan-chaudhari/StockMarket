import { useEffect, useMemo, useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { listFunds } from '../api/funds'
import Layout from '../components/Layout'
import Breadcrumbs from '../components/Breadcrumbs'
import { Panel, Badge, EmptyState } from '../components/ui'
import PageSkeleton from '../components/ui/PageSkeleton'
import userMessage from '../lib/apiError'
import { semanticColor } from '../lib/theme'
import { signedPct } from '../lib/signals'

const PER_PAGE = 100
const MAX_PAGES = 150
const CONCURRENCY = 6

// The list endpoint has no AMC filter, so the universe is scanned once per
// session and cached; each AMC page then filters it client-side.
let universeCache = null
let universePromise = null

const norm = (value) =>
  (value == null ? '' : String(value)).trim().toLowerCase().replace(/\s+/g, ' ')

async function fetchUniverse() {
  if (universeCache) return universeCache
  if (!universePromise) {
    universePromise = (async () => {
      const first = await listFunds({ page: 1, per_page: PER_PAGE })
      const funds = [...(first.data?.funds ?? [])]
      const pages = Math.min(first.data?.pages ?? 1, MAX_PAGES)
      let failed = false
      let next = 2
      const worker = async () => {
        while (next <= pages) {
          const page = next
          next += 1
          try {
            const r = await listFunds({ page, per_page: PER_PAGE })
            funds.push(...(r.data?.funds ?? []))
          } catch {
            failed = true
          }
        }
      }
      await Promise.all(
        Array.from({ length: Math.max(0, Math.min(CONCURRENCY, pages - 1)) }, worker)
      )
      if (failed) {
        universePromise = null
        throw new Error('Failed to load the fund universe.')
      }
      universeCache = funds
      return funds
    })().catch((err) => {
      universePromise = null
      throw err
    })
  }
  return universePromise
}

function pct(v, digits = 1) {
  return v == null ? '—' : `${(Number(v) * 100).toFixed(digits)}%`
}

function aumLabel(v) {
  return v == null ? '—' : `₹${Number(v).toLocaleString('en-IN', { maximumFractionDigits: 0 })} Cr`
}

function planLabel(f) {
  if (f.plan_type) return f.plan_type
  const name = (f.scheme_name || '').toLowerCase()
  if (name.includes('direct')) return 'Direct'
  if (name.includes('regular')) return 'Regular'
  return '—'
}

export default function Amc() {
  const { amcId } = useParams()
  const navigate = useNavigate()
  const target = norm(amcId)

  const [funds, setFunds] = useState([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [category, setCategory] = useState('')

  useEffect(() => {
    let cancelled = false
    setLoading(true)
    setError('')
    setFunds([])
    setCategory('')

    fetchUniverse()
      .then((all) => {
        if (cancelled) return
        setFunds(
          all.filter((f) => norm(f.amc_name) === target || norm(f.amc_short_name) === target)
        )
      })
      .catch((err) => {
        if (!cancelled) setError(userMessage(err, 'Failed to load schemes for this fund house.'))
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })

    return () => {
      cancelled = true
    }
  }, [target])

  const categories = useMemo(
    () => [...new Set(funds.map((f) => f.sebi_category).filter(Boolean))].sort(),
    [funds]
  )

  const visible = useMemo(
    () => (category ? funds.filter((f) => f.sebi_category === category) : funds),
    [funds, category]
  )

  const amcName = funds[0]?.amc_name || amcId

  if (loading) {
    return <PageSkeleton label="Loading fund house…" lines={6} />
  }

  return (
    <Layout>
      <Breadcrumbs
        className="mb-4"
        items={[
          { label: 'Home', to: '/dashboard' },
          { label: 'Funds', to: '/screener' },
          { label: amcName || 'Fund house' },
        ]}
      />

      <div className="mb-6">
        <h1 className="m-0 text-[1.4rem] font-semibold text-[#E5E7EB]">{amcName || 'Fund house'}</h1>
        {!loading && (
          <div className="mt-1 text-[0.8rem] text-[#94A3B8]">
            {`${visible.length.toLocaleString()} scheme${visible.length === 1 ? '' : 's'}${
              category ? ` in ${category}` : ''
            }`}
          </div>
        )}
      </div>

      {!loading && !error && funds.length > 0 && (
        <Panel title="Filters" className="animate-fade-in mb-4">
          <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
            <div>
              <label className="label-md mb-1.5 block">Category</label>
              <select
                className="input-glass cursor-pointer"
                value={category}
                onChange={(e) => setCategory(e.target.value)}
              >
                <option value="">All Categories</option>
                {categories.map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>
            </div>
          </div>
        </Panel>
      )}

      <Panel bodyFlush className="animate-fade-in">
        <div className="overflow-x-auto">
          <table className="matrix-table" aria-label={`Schemes from ${amcName || 'fund house'}`}>
            <caption className="sr-only">Schemes from {amcName || 'fund house'}</caption>
            <thead>
              <tr>
                <th scope="col" style={{ textAlign: 'left' }}>Fund</th>
                <th scope="col" style={{ textAlign: 'left' }}>Category</th>
                <th scope="col" style={{ textAlign: 'left' }}>Plan</th>
                  <th scope="col" style={{ textAlign: 'right' }}>Tier</th>
                <th scope="col" style={{ textAlign: 'right' }}>3Y CAGR</th>
                <th scope="col" style={{ textAlign: 'right' }}>TER</th>
                <th scope="col" style={{ textAlign: 'right' }}>AUM</th>
              </tr>
            </thead>
            <tbody>
              {error && (
                <tr>
                  <td colSpan={7}>
                    <EmptyState title={error} reason="Check the fund house name or try again." />
                  </td>
                </tr>
              )}

              {!loading && !error && visible.length === 0 && (
                <tr>
                  <td colSpan={7}>
                    <EmptyState
                      title={
                        funds.length === 0
                          ? 'No schemes found for this fund house'
                          : 'No schemes match the selected category'
                      }
                      reason={
                        funds.length === 0
                          ? 'This AMC may not have any active schemes in the dataset.'
                          : 'Choose another category to see more schemes.'
                      }
                    />
                  </td>
                </tr>
              )}

              {visible.map((f) => (
                <tr
                  key={f.scheme_code}
                  className="cursor-pointer"
                  onClick={() => navigate(`/funds/${f.scheme_code}`)}
                >
                  <td className="max-w-[280px]">
                    {/* A real link, not just a clickable row: keyboard-reachable, announced as a
                        link, and right-click / open-in-new-tab work. The row onClick stays as a
                        mouse convenience (found by scripts/a11y_scan.py). */}
                    <Link
                      to={`/funds/${f.scheme_code}`}
                      className="truncate font-medium text-[#E5E7EB] hover:underline"
                      onClick={(e) => e.stopPropagation()}
                    >
                      {f.scheme_name}
                    </Link>
                  </td>
                  <td>
                    <span className="badge badge-default">{f.sebi_category ?? '—'}</span>
                  </td>
                  <td className="text-[#94A3B8]">{planLabel(f)}</td>
                  <td className="text-right">
                    {f.tier_display || f.tier ? (
                      <Badge variant={f.tier_display === 'Top' ? 'green' : f.tier_display === 'Good' ? 'blue' : f.tier_display === 'Weak' ? 'red' : 'default'}>
                        {f.tier_display || f.tier}
                      </Badge>
                    ) : (
                      <span className="text-[#8A9CB5]">—</span>
                    )}
                  </td>
                  {/* UX-025: the sign was carried only by colour. `signedPct` states it in the text
                      too, so the meaning survives greyscale and a screen reader. */}
                  <td
                    className="num text-right"
                    style={{ color: semanticColor(f.cagr_3y, '#94A3B8') }}
                  >
                    {signedPct(f.cagr_3y)}
                  </td>
                  <td className="num text-right text-[#8A9CB5]">
                    {f.ter_percent != null ? `${f.ter_percent}%` : '—'}
                  </td>
                  <td className="num text-right text-[#94A3B8]">{aumLabel(f.aum_crores)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Panel>
    </Layout>
  )
}
