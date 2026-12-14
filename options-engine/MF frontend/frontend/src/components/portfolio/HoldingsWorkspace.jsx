import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useQueries, useQueryClient } from '@tanstack/react-query'
import { Panel, Button, Badge, EmptyState } from '../ui'
import PageSkeleton from '../../components/ui/PageSkeleton'
import { Plus, PencilSimple, Trash, Info, ArrowRight, ClockCounterClockwise } from '../icons'
import LedgerOverview from './LedgerOverview'
import PortfolioHealthPanel from './PortfolioHealthPanel'
import ActionCenter from './ActionCenter'
import RebalancingStudio from './RebalancingStudio'
import ScenarioPanel from './ScenarioPanel'
import ContributionPanel from './ContributionPanel'
import PlanVsHoldings from './PlanVsHoldings'
import ReplacementsPanel from './ReplacementsPanel'
import HoldingsTable from './HoldingsTable'
import AddHoldingDialog from './AddHoldingDialog'
import {
  getLedger, getPortfolioHealth, getPortfolioDiagnosis, getPortfolioRebalancing,
  getPortfolioScenario, getPortfolioContribution, getVsPlan, getSnapshots, recordSnapshot,
  acknowledgeRebalancing, getReplacements, listTransactions, voidTransaction,
} from '../../api/ledger'
import { setPortfolioContext, clearPortfolioContext } from '../../lib/portfolioContext'
import { theme } from '../../lib/theme'
import { formatINR, formatNum, toNum } from '../../lib/format'

/**
 * The Holdings workspace — what you actually own.
 *
 * Deliberately **not** wrapped in `Layout`: it is the body of the one Portfolio page (which
 * supplies the shell, the title and the tab bar). `Layout` already constrains the width to
 * 1480px with 2rem of padding, so this component adds no width of its own — doing so double-
 * constrained the content and pushed it out of alignment with the per-fund screens.
 *
 * The page is long by design, so it is grouped into five sections with a nav, and each fact is
 * stated **once**: freshness lives in one line at the top rather than being repeated by every
 * panel that happens to carry the ledger disclosures.
 */

const TYPE_LABEL = {
  PURCHASE: 'Purchase',
  SIP: 'SIP',
  ADDITIONAL_PURCHASE: 'Additional',
  REDEMPTION: 'Redemption',
  SWITCH_IN: 'Switch in',
  SWITCH_OUT: 'Switch out',
  DIVIDEND_REINVEST: 'Dividend reinvested',
  DIVIDEND_PAYOUT: 'Dividend paid out',
}

const CREDIT = new Set(['PURCHASE', 'SIP', 'ADDITIONAL_PURCHASE', 'SWITCH_IN', 'DIVIDEND_REINVEST'])

const SECTIONS = [
  { id: 'overview', label: 'Overview' },
  { id: 'action', label: 'Action' },
  { id: 'holdings', label: 'Holdings' },
  { id: 'rebalancing', label: 'Rebalancing' },
  { id: 'vs-plan', label: 'Plan vs holdings' },
  { id: 'alternatives', label: 'Alternatives' },
  { id: 'health', label: 'Health' },
  { id: 'history', label: 'History' },
]

function money(v) {
  const n = toNum(v)
  return n == null ? '—' : formatINR(n, 0)
}

export default function HoldingsWorkspace() {
  const [dialog, setDialog] = useState({ open: false, prefill: null, editing: null })
  const [actionError, setActionError] = useState('')
  const [focusScheme, setFocusScheme] = useState(null)
  const [holdingView, setHoldingView] = useState('holdings')
  const [showScenario, setShowScenario] = useState(false)

  /* ── The portfolio's ten reads, CACHED ────────────────────────────────────────
     These used to be one `Promise.all` into ten `useState` values with no cache at all, so EVERY
     navigation to /portfolio re-issued all ten requests and the page blocked until the SLOWEST one
     finished before rendering anything. TanStack Query was already configured; this path bypassed
     it entirely - the same anti-pattern that made the Screener slow.

     Now each read is its own cached query, which gives two things: returning to the page is
     instant, and each panel renders as its own data arrives instead of the whole page waiting on
     the heaviest call (diagnosis and rebalancing are the slow ones). */
  const results = useQueries({
    queries: [
      { queryKey: ['portfolio', 'ledger'], queryFn: async () => (await getLedger()).data },
      { queryKey: ['portfolio', 'transactions'],
        queryFn: async () => (await listTransactions()).data.transactions ?? [] },
      { queryKey: ['portfolio', 'health'], queryFn: async () => (await getPortfolioHealth()).data },
      { queryKey: ['portfolio', 'diagnosis'],
        queryFn: async () => (await getPortfolioDiagnosis()).data },
      { queryKey: ['portfolio', 'rebalancing'],
        queryFn: async () => (await getPortfolioRebalancing()).data },
      { queryKey: ['portfolio', 'scenario'],
        queryFn: async () => (await getPortfolioScenario()).data },
      { queryKey: ['portfolio', 'contribution'],
        queryFn: async () => (await getPortfolioContribution()).data },
      { queryKey: ['portfolio', 'vsPlan'], queryFn: async () => (await getVsPlan()).data },
      { queryKey: ['portfolio', 'snapshots'],
        queryFn: async () => (await getSnapshots()).data?.snapshots ?? [] },
      { queryKey: ['portfolio', 'replacements'],
        queryFn: async () => (await getReplacements()).data },
    ],
  })
  const [ledgerQ, txnsQ, healthQ, diagQ, rebQ, scenQ, contribQ, vsPlanQ, snapsQ, replQ] = results

  const summary = ledgerQ.data ?? null
  const txns = txnsQ.data ?? []
  const health = healthQ.data ?? null
  const diagnosis = diagQ.data ?? null
  const rebalancing = rebQ.data ?? null
  const scenario = scenQ.data ?? null
  const contribution = contribQ.data ?? null
  const vsPlan = vsPlanQ.data ?? null
  const snapshots = snapsQ.data ?? []
  const replacements = replQ.data ?? null

  const loading = results.some((r) => r.isLoading)
  const failed = results.find((r) => r.error)?.error
  // `actionError` is for a failed MUTATION (voiding a transaction, recording a review), which is a
  // different thing from a failed read - but it is surfaced in the same place, so it is merged in.
  const error = failed
    ? (failed.response?.data?.message || 'Failed to load your holdings')
    : actionError

  // Refresh re-fetches the whole portfolio namespace, and is a stable callback (the query client
  // does not change identity), so it cannot cause a render loop.
  const queryClient = useQueryClient()
  const load = useCallback(
    () => queryClient.invalidateQueries({ queryKey: ['portfolio'] }),
    [queryClient],
  )

  // Persist one valuation snapshot per mount, exactly as before, but keyed off the ledger data
  // arriving rather than off a single combined load.
  const snapshotRecorded = useRef(false)
  useEffect(() => {
    if (!snapshotRecorded.current && (summary?.totals?.n_holdings ?? 0) > 0) {
      snapshotRecorded.current = true
      recordSnapshot().catch(() => {})
    }
  }, [summary])

  // Publish a POINTER to the assistant so it answers about this portfolio (ADR-062).
  useEffect(() => {
    setPortfolioContext({
      questions: [
        'What is my portfolio worth?',
        'How healthy is my portfolio?',
        'Which of my funds need a review?',
        'Do I need to rebalance?',
      ],
    })
    return () => clearPortfolioContext()
  }, [])

  const shownTxns = useMemo(
    () => (focusScheme ? txns.filter((t) => t.scheme_id === focusScheme) : txns),
    [txns, focusScheme],
  )

  const handleVoid = (txn) => {
    if (!window.confirm('Remove this transaction? Your holdings and gains will be recalculated.')) return
    voidTransaction(txn.id).then(load).catch(() => setActionError('Could not remove that transaction.'))
  }

  const closeDialog = () => setDialog({ open: false, prefill: null, editing: null })
  const freshness = summary?.freshness ?? {}
  const navSanity = summary?.nav_sanity ?? []

  if (loading && !summary) return <PageSkeleton label="Loading your holdings…" lines={6} embedded />

  return (
    <div className="flex flex-col gap-4">
      {error && (
        <div className="rounded-lg border px-4 py-3 text-[12px]"
          style={{ color: theme.negative.base, borderColor: theme.negative.border, background: theme.negative.bgSoft }}>
          {error}
        </div>
      )}

      {!loading && summary && (
        <>
          {/* One freshness line for the whole page. */}
          {freshness.message && (
            <div className="flex items-start gap-2 rounded-lg border px-4 py-2.5 text-[11px] leading-relaxed"
              style={{ color: theme.warning.light, borderColor: theme.warning.border, background: theme.warning.bgSoft }}>
              <ClockCounterClockwise size={14} className="mt-0.5 shrink-0" />
              <span>{freshness.message}</span>
            </div>
          )}
          {navSanity.length > 0 && (
            <div className="flex flex-col gap-1.5 rounded-lg border px-4 py-3"
              style={{ color: theme.negative.light, borderColor: theme.negative.border, background: theme.negative.bgSoft }}>
              <div className="text-[11px] font-semibold uppercase tracking-wider" style={{ color: theme.negative.base }}>
                Check these purchase prices
              </div>
              {navSanity.map((s) => (
                <div key={s.transaction_id} className="text-[11px] leading-relaxed">
                  Transaction #{s.transaction_id} on {s.txn_date} records a NAV of{' '}
                  <strong>₹{s.entered_nav}</strong>, but the fund's NAV that day was{' '}
                  <strong>₹{s.actual_nav}</strong> ({s.gap_pct > 0 ? '+' : ''}{s.gap_pct}%). The units and the
                  gain will be wrong unless that price is intentional.
                </div>
              ))}
            </div>
          )}

          <nav aria-label="Sections"
            className="flex flex-wrap items-center justify-between gap-2 rounded-lg border px-1.5 py-1.5"
            style={{ borderColor: theme.border.whiteLow, background: 'rgba(255,255,255,0.015)' }}>
            <div className="flex flex-wrap gap-1">
              {SECTIONS.map((s) => (
                <button key={s.id} type="button"
                  onClick={() => document.getElementById(s.id)?.scrollIntoView({ behavior: 'smooth', block: 'start' })}
                  className="rounded-md px-2.5 py-1 text-[11px] transition-colors hover:bg-[rgba(255,255,255,0.05)]"
                  style={{ color: theme.text.secondary }}>
                  {s.label}
                </button>
              ))}
            </div>
            <Button variant="primary" onClick={() => setDialog({ open: true, prefill: null, editing: null })}>
              <Plus size={14} /> Add holding
            </Button>
          </nav>

          <LedgerOverview id="overview" summary={summary} snapshots={snapshots} />

          <ActionCenter id="action" diagnosis={diagnosis} rebalancing={rebalancing} health={health} />

          {summary.totals?.n_holdings > 0 && (
            <div id="holdings" className="flex flex-col gap-3">
              <div className="flex items-center gap-2">
                {[
                  { key: 'holdings', label: 'Holdings' },
                  { key: 'contribution', label: 'What drove the return' },
                ].map((v) => (
                  <button key={v.key} type="button" onClick={() => setHoldingView(v.key)}
                    className="rounded-md px-3 py-1.5 text-[11px] font-medium transition-colors"
                    style={{
                      color: holdingView === v.key ? theme.text.primary : theme.text.muted,
                      background: holdingView === v.key ? 'rgba(255,255,255,0.06)' : 'transparent',
                      border: `1px solid ${holdingView === v.key ? theme.border.whiteMid : 'transparent'}`,
                    }}>
                    {v.label}
                  </button>
                ))}
              </div>
              {holdingView === 'holdings' ? (
                <HoldingsTable
                  holdings={summary.holdings ?? []}
                  onAddForFund={(h) => setDialog({ open: true, prefill: h, editing: null })}
                  onViewTransactions={(h) => setFocusScheme(h.scheme_id)}
                />
              ) : (
                <ContributionPanel payload={contribution} />
              )}
            </div>
          )}

          <div id="rebalancing" className="flex flex-col gap-3">
            <RebalancingStudio
              payload={rebalancing}
              onAcknowledge={() => acknowledgeRebalancing()
                .then(load)
                .catch(() => setActionError('Could not record that review.'))}
            />
            {/* The whole-portfolio alternative lives here rather than as its own panel: it is
                the same question (should anything change?) answered with an optimiser. */}
            <div className="flex flex-col gap-3">
              <button type="button" onClick={() => setShowScenario((v) => !v)}
                className="flex items-center gap-2 self-start rounded-md px-3 py-1.5 text-[11px] transition-colors hover:bg-[rgba(255,255,255,0.05)]"
                style={{ color: theme.text.secondary }}>
                <ArrowRight size={13} style={{ transform: showScenario ? 'rotate(90deg)' : 'none' }} />
                {showScenario ? 'Hide' : 'Show'} the whole-portfolio alternative
              </button>
              {showScenario && <ScenarioPanel payload={scenario} />}
            </div>
          </div>

          <PlanVsHoldings id="vs-plan" payload={vsPlan} />

          <ReplacementsPanel id="alternatives" payload={replacements} />

          <PortfolioHealthPanel id="health" payload={health} />

          <Panel id="history" title="Transaction history"
            subtitle={focusScheme ? 'Filtered to one fund' : 'Every entry behind the numbers above'}
            action={focusScheme ? (
              <Button variant="subtle" size="sm" onClick={() => setFocusScheme(null)}>Clear filter</Button>
            ) : null}
            bodyClassName="!px-0">
            {shownTxns.length === 0 ? (
              <EmptyState title="No transactions"
                reason={focusScheme ? 'This fund has no transactions.' : 'Add your first purchase to begin.'} />
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full min-w-[760px] text-left">
                  <thead>
                    <tr className="text-[10px] uppercase tracking-wider" style={{ color: theme.text.muted }}>
                      <th className="px-5 py-2 font-medium">Date</th>
                      <th className="px-3 py-2 font-medium">Type</th>
                      <th className="px-3 py-2 font-medium">Fund</th>
                      <th className="px-3 py-2 text-right font-medium">Amount</th>
                      <th className="px-3 py-2 text-right font-medium">NAV</th>
                      <th className="px-3 py-2 text-right font-medium">Units</th>
                      <th className="px-5 py-2 text-right font-medium">Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {shownTxns.map((t) => (
                      <tr key={t.id} className="border-t" style={{ borderColor: theme.border.whiteLow }}>
                        <td className="px-5 py-2.5 font-mono text-[11px]" style={{ color: theme.text.secondary }}>{t.txn_date}</td>
                        <td className="px-3 py-2.5">
                          <Badge variant={CREDIT.has(t.txn_type) ? 'blue' : 'amber'}>
                            {TYPE_LABEL[t.txn_type] ?? t.txn_type}
                          </Badge>
                        </td>
                        <td className="px-3 py-2.5">
                          <span className="block max-w-[240px] truncate text-[11px]" style={{ color: theme.text.primary }}>
                            {t.scheme_name ?? `Scheme ${t.scheme_id}`}
                          </span>
                          {t.units_is_estimated && (
                            <span className="text-[9px]" style={{ color: theme.warning.base }}>estimated</span>
                          )}
                        </td>
                        <td className="px-3 py-2.5 text-right font-mono text-[11px] tabular-nums" style={{ color: theme.text.secondary }}>
                          {money(t.amount)}
                        </td>
                        <td className="px-3 py-2.5 text-right font-mono text-[11px] tabular-nums" style={{ color: theme.text.secondary }}>
                          {toNum(t.nav) == null ? '—' : formatNum(t.nav, 4)}
                        </td>
                        <td className="px-3 py-2.5 text-right font-mono text-[11px] tabular-nums" style={{ color: theme.text.secondary }}>
                          {toNum(t.units) == null ? '—' : formatNum(t.units, 3)}
                        </td>
                        <td className="px-5 py-2.5">
                          <div className="flex items-center justify-end gap-1">
                            <Button variant="subtle" size="icon" title="Correct this entry"
                              onClick={() => setDialog({ open: true, prefill: null, editing: t })}>
                              <PencilSimple size={14} />
                            </Button>
                            <Button variant="subtle" size="icon" title="Remove this entry"
                              onClick={() => handleVoid(t)}>
                              <Trash size={14} />
                            </Button>
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Panel>

          <div className="flex items-start gap-2 rounded-lg border px-4 py-3 text-[11px] leading-relaxed"
            style={{ color: theme.text.muted, borderColor: theme.border.whiteLow, background: 'rgba(255,255,255,0.015)' }}>
            <Info size={14} className="mt-0.5 shrink-0" />
            <span>
              Cost basis uses <strong style={{ color: theme.text.secondary }}>FIFO</strong> — the
              Indian tax rule for mutual-fund units — so a redemption consumes your oldest units
              first. Units are marked <em>estimated</em> only when the purchase NAV you entered was
              approximate.
            </span>
          </div>
        </>
      )}

      <AddHoldingDialog
        open={dialog.open}
        prefillScheme={dialog.prefill}
        editing={dialog.editing}
        onClose={closeDialog}
        onSaved={load}
      />
    </div>
  )
}
