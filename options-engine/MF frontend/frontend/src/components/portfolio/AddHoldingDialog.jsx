import { useEffect, useRef, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Button, Badge, Dialog } from '../ui'
import MoneyInput from '../inputs/MoneyInput'
import { MagnifyingGlass, X, Check } from '../icons'
import { theme } from '../../lib/theme'
import { listFunds, getNavOn } from '../../api/funds'
import { addTransaction, updateTransaction } from '../../api/ledger'

/**
 * Add (or correct) a ledger transaction (ADR-056).
 *
 * The form teaches the difference between amount, NAV and units, and it never invents a
 * value: if the user does not know the units, they are derived from amount ÷ NAV and the
 * result is marked **estimated** whenever the price itself was approximate.
 */

const TXN_TYPES = [
  { value: 'PURCHASE', label: 'Purchase (lumpsum)' },
  { value: 'SIP', label: 'SIP instalment' },
  { value: 'ADDITIONAL_PURCHASE', label: 'Additional purchase' },
  { value: 'REDEMPTION', label: 'Redemption' },
  { value: 'SWITCH_IN', label: 'Switch in' },
  { value: 'SWITCH_OUT', label: 'Switch out' },
  { value: 'DIVIDEND_REINVEST', label: 'Dividend reinvested' },
  { value: 'DIVIDEND_PAYOUT', label: 'Dividend paid out' },
]

const DEBIT = new Set(['REDEMPTION', 'SWITCH_OUT', 'DIVIDEND_PAYOUT'])

const emptyForm = {
  txn_type: 'PURCHASE',
  txn_date: new Date().toISOString().slice(0, 10),
  amount: '',
  nav: '',
  units: '',
  nav_is_estimated: false,
  folio_label: '',
  note: '',
}

function Field({ label, hint, children }) {
  return (
    <label className="flex flex-col gap-1">
      <span className="text-[10px] uppercase tracking-wider" style={{ color: theme.text.muted }}>{label}</span>
      {children}
      {hint && <span className="text-[10px] leading-snug" style={{ color: theme.text.muted }}>{hint}</span>}
    </label>
  )
}

const inputStyle = {
  background: 'rgba(255,255,255,0.03)',
  border: `1px solid ${theme.border.whiteLow}`,
  color: theme.text.primary,
  borderRadius: '0.5rem',
  padding: '0.4rem 0.6rem',
  fontSize: '12px',
}

export default function AddHoldingDialog({ open, onClose, onSaved, prefillScheme = null, editing = null }) {
  const [form, setForm] = useState(emptyForm)
  const [scheme, setScheme] = useState(null)
  const [query, setQuery] = useState('')
  const [results, setResults] = useState([])
  const [searching, setSearching] = useState(false)
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  const timer = useRef(null)

  // Reset / prefill whenever the dialog opens.
  useEffect(() => {
    if (!open) return
    setError('')
    if (editing) {
      setScheme(editing.scheme ?? null)
      setForm({
        txn_type: editing.txn_type ?? 'PURCHASE',
        txn_date: editing.txn_date ?? emptyForm.txn_date,
        amount: editing.amount ?? '',
        nav: editing.nav ?? '',
        units: editing.units ?? '',
        nav_is_estimated: Boolean(editing.nav_is_estimated),
        folio_label: editing.folio_label ?? '',
        note: editing.note ?? '',
      })
    } else {
      setScheme(prefillScheme ?? null)
      setForm(emptyForm)
    }
    setQuery('')
    setResults([])
  }, [open, editing, prefillScheme])

  // Debounced fund search.
  useEffect(() => {
    if (!open || scheme || query.trim().length < 2) {
      setResults([])
      return undefined
    }
    if (timer.current) clearTimeout(timer.current)
    timer.current = setTimeout(() => {
      setSearching(true)
      listFunds({ search: query.trim(), per_page: 12, one_per_fund: 1 })
        .then((r) => setResults(r.data?.funds ?? r.data?.items ?? []))
        .catch(() => setResults([]))
        .finally(() => setSearching(false))
    }, 300)
    return () => timer.current && clearTimeout(timer.current)
  }, [query, open, scheme])

  // ── UX-021: check the purchase NAV as it is entered ─────────────────────────
  // The platform already flags an implausible purchase price (`nav_sanity`) — but only *after* the
  // transaction is saved, which is too late to prevent the mistake. Looking the fund's NAV up for the
  // chosen date lets the dialog warn while the user can still fix it.
  const schemeCodeForNav = scheme?.scheme_code ?? editing?.scheme_code ?? null
  const navCheckQuery = useQuery({
    queryKey: ['nav-on', schemeCodeForNav, form.txn_date],
    enabled: open && Boolean(schemeCodeForNav) && Boolean(form.txn_date),
    staleTime: 30 * 60 * 1000,
    retry: false,
    queryFn: async () => (await getNavOn(schemeCodeForNav, form.txn_date)).data,
  })
  const expectedNav = navCheckQuery.data?.nav ?? null
  const enteredNav = Number(form.nav)
  const navGapPct = (expectedNav != null && expectedNav > 0 && Number.isFinite(enteredNav) && enteredNav > 0)
    ? ((enteredNav - expectedNav) / expectedNav) * 100
    : null
  // A 2% tolerance: NAVs move daily and a same-day quote can differ by a rounding convention, but a
  // genuine fat-finger (a missing zero, a wrong fund) is far outside this band.
  const navLooksWrong = navGapPct != null && Math.abs(navGapPct) > 2

  if (!open) return null

  const isDebit = DEBIT.has(form.txn_type)
  const derivedUnits = (() => {
    const a = Number(form.amount)
    const n = Number(form.nav)
    if (!form.units && a > 0 && n > 0) return (a / n).toFixed(4)
    return null
  })()

  const set = (key, value) => setForm((f) => ({ ...f, [key]: value }))

  const submit = async (e) => {
    e.preventDefault()
    setError('')
    if (!scheme && !editing?.scheme_id) {
      setError('Choose a fund first.')
      return
    }
    if (!form.amount && !form.units) {
      setError('Enter an amount (or the units).')
      return
    }
    setSaving(true)
    const body = {
      // The fund list returns `scheme_code` (the stable AMFI id) and no internal id, so that
      // is what we send — the API accepts either.
      scheme_code: scheme?.scheme_code ?? editing?.scheme_code ?? null,
      scheme_id: scheme?.scheme_id ?? editing?.scheme_id ?? null,
      txn_type: form.txn_type,
      txn_date: form.txn_date,
      amount: form.amount === '' ? null : Number(form.amount),
      nav: form.nav === '' ? null : Number(form.nav),
      units: form.units === '' ? null : Number(form.units),
      nav_is_estimated: form.nav_is_estimated,
      folio_label: form.folio_label || null,
      note: form.note || null,
    }
    try {
      if (editing?.id) await updateTransaction(editing.id, body)
      else await addTransaction(body)
      onSaved?.()
      onClose?.()
    } catch (err) {
      setError(err.response?.data?.message || 'Could not save the transaction.')
    } finally {
      setSaving(false)
    }
  }

  return (
    // UI-33: migrated to the shared Dialog. It hand-rolled its own overlay, so it had no focus trap,
    // no focus restoration, and no Escape handling — a keyboard user could Tab behind it and lose
    // their place. It also sat at `z-50`, i.e. BELOW the mobile drawer (90).
    <Dialog
      open={open}
      onClose={onClose}
      labelledBy="add-holding-title"
      scrollable
      panelClassName="max-w-lg"
    >
      <form onSubmit={submit}>
        <div className="mb-4 flex items-start justify-between gap-4">
          <div>
            <h3 id="add-holding-title" className="text-[0.95rem] font-semibold" style={{ color: theme.text.primary }}>
              {editing ? 'Correct a transaction' : 'Add a holding'}
            </h3>
            <p className="mt-0.5 text-[11px]" style={{ color: theme.text.muted }}>
              Record what you actually invested — the value, gains and XIRR are computed from it.
            </p>
          </div>
          <Button variant="subtle" size="icon" onClick={onClose} aria-label="Close">
            <X size={14} />
          </Button>
        </div>

        {/* Fund picker */}
        {scheme ? (
          <div
            className="mb-3 flex items-center justify-between gap-3 rounded-lg px-3 py-2"
            style={{ background: 'rgba(74,127,179,0.10)', border: `1px solid ${theme.accent.border}` }}
          >
            <div className="min-w-0">
              <div className="truncate text-[12px] font-medium" style={{ color: theme.text.primary }}>
                {scheme.scheme_name}
              </div>
              <div className="text-[10px]" style={{ color: theme.text.muted }}>
                {scheme.scheme_category ?? scheme.sebi_category ?? '—'}
                {scheme.plan_type ? ` · ${scheme.plan_type}` : ''}
              </div>
            </div>
            {!editing && (
              <Button variant="subtle" size="sm" onClick={() => setScheme(null)}>Change</Button>
            )}
          </div>
        ) : (
          <div className="mb-3">
            <Field label="Fund">
              <div className="relative">
                <span className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2" style={{ color: theme.text.muted }}>
                  <MagnifyingGlass size={14} />
                </span>
                <input
                  autoFocus
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="Search by fund name…"
                  style={{ ...inputStyle, width: '100%', paddingLeft: 'var(--field-pad-icon)' }}
                />
              </div>
            </Field>
            {searching && <p className="mt-1 text-[10px]" style={{ color: theme.text.muted }}>Searching…</p>}
            {results.length > 0 && (
              <ul
                className="mt-2 max-h-52 overflow-y-auto rounded-lg"
                style={{ border: `1px solid ${theme.border.whiteLow}` }}
              >
                {results.map((f) => (
                  <li key={f.scheme_code}>
                    <button
                      type="button"
                      onClick={() => { setScheme(f); setResults([]); setQuery('') }}
                      className="flex w-full items-center justify-between gap-3 px-3 py-2 text-left transition-colors hover:bg-[rgba(255,255,255,0.04)]"
                    >
                      <span className="min-w-0">
                        <span className="block truncate text-[12px]" style={{ color: theme.text.primary }}>{f.scheme_name}</span>
                        <span className="block text-[10px]" style={{ color: theme.text.muted }}>
                          {f.sebi_category ?? '—'}{f.amc_name ? ` · ${f.amc_name}` : ''}
                        </span>
                      </span>
                      {f.plan_type && (
                        <Badge variant={f.plan_type === 'Direct' ? 'green' : 'default'}>{f.plan_type}</Badge>
                      )}
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}

        <div className="grid grid-cols-2 gap-3">
          <Field label="Transaction type">
            <select value={form.txn_type} onChange={(e) => set('txn_type', e.target.value)} style={inputStyle}>
              {TXN_TYPES.map((t) => <option key={t.value} value={t.value}>{t.label}</option>)}
            </select>
          </Field>
          <Field label="Date">
            <input type="date" value={form.txn_date} onChange={(e) => set('txn_date', e.target.value)} style={inputStyle} />
          </Field>
          <Field label={isDebit ? 'Redemption amount (₹)' : 'Amount invested (₹)'}>
            <MoneyInput
              id="holding-amount"
              value={form.amount}
              onChange={(v) => set('amount', v)}
              placeholder="e.g. 25,00,000"
            />
          </Field>
          <Field label="NAV at purchase (₹)" hint="Leave blank if unknown — we will derive it from amount ÷ units.">
            <MoneyInput
              id="holding-nav"
              value={form.nav}
              onChange={(v) => set('nav', v)}
              placeholder="e.g. 42.1850"
              showWords={false}
            />
            {/* UX-021: warn BEFORE save, while the number can still be corrected. */}
            {navLooksWrong && (
              <p
                role="alert"
                className="mt-2 rounded-md border border-[rgba(201,180,115,0.3)] bg-[rgba(201,180,115,0.07)] px-3 py-2 text-[0.75rem] leading-relaxed text-[#C9B473]"
              >
                The fund&apos;s NAV on {navCheckQuery.data?.nav_date} was ₹{Number(expectedNav).toFixed(4)},
                but you entered ₹{enteredNav.toFixed(4)} ({navGapPct > 0 ? '+' : ''}{navGapPct.toFixed(1)}%).
                The units and the gain will be wrong unless that price is intentional.
              </p>
            )}
          </Field>
          <Field
            label="Units (optional)"
            hint={derivedUnits ? `Will be derived as ${derivedUnits} from amount ÷ NAV.` : 'Leave blank and we compute it.'}
          >
            <MoneyInput
              id="holding-units"
              value={form.units}
              onChange={(v) => set('units', v)}
              placeholder="auto"
              showWords={false}
            />
          </Field>
          <Field label="Folio label (optional)">
            <input value={form.folio_label} onChange={(e) => set('folio_label', e.target.value)}
              placeholder="e.g. HDFC-1234" style={inputStyle} />
          </Field>
        </div>

        <label className="mt-3 flex items-center gap-2 text-[11px]" style={{ color: theme.text.secondary }}>
          <input
            type="checkbox"
            checked={form.nav_is_estimated}
            onChange={(e) => set('nav_is_estimated', e.target.checked)}
          />
          This NAV is approximate — mark the units and gains as estimated
        </label>

        <div className="mt-3">
          <Field label="Note (optional)">
            <input value={form.note} onChange={(e) => set('note', e.target.value)}
              placeholder="Anything you want to remember" style={inputStyle} />
          </Field>
        </div>

        {error && (
          <p className="mt-3 rounded-md px-3 py-2 text-[11px]"
            style={{ color: theme.negative.base, background: theme.negative.bgSoft, border: `1px solid ${theme.negative.border}` }}>
            {error}
          </p>
        )}

        <div className="mt-4 flex items-center justify-end gap-2">
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button variant="primary" type="submit" disabled={saving}>
            <Check size={14} /> {saving ? 'Saving…' : editing ? 'Save correction' : 'Add to holdings'}
          </Button>
        </div>
      </form>
    </Dialog>
  )
}
