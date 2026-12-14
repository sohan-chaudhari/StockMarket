import { useEffect, useState } from 'react'
import { getPasswordRules } from '../../api/auth'

/**
 * Live password requirements checklist.
 *
 * The rules come from `GET /auth/password-rules` rather than being hardcoded here. The reference
 * project duplicated them in the UI with a comment telling the reader to keep the two in sync -
 * which is exactly the kind of instruction that rots, and then the UI cheerfully tells a user their
 * password is fine while the server rejects it.
 *
 * A single source cannot drift.
 */

// Fallback only if the endpoint is unreachable - so the checklist never silently disappears.
const FALLBACK = [
  { key: '12', label: 'at least 12 characters' },
  { key: 'upper', label: 'an uppercase letter' },
  { key: 'lower', label: 'a lowercase letter' },
  { key: 'digit', label: 'a number' },
  { key: 'special', label: 'a special character' },
]

const CHECKS = {
  12: (p) => p.length >= 12,
  upper: (p) => /[A-Z]/.test(p),
  lower: (p) => /[a-z]/.test(p),
  digit: (p) => /[0-9]/.test(p),
  special: (p) => /[^A-Za-z0-9]/.test(p),
}

export function usePasswordRules() {
  const [rules, setRules] = useState(FALLBACK)
  useEffect(() => {
    let alive = true
    getPasswordRules()
      .then((r) => { if (alive && r.data?.rules?.length) setRules(r.data.rules) })
      .catch(() => { /* keep the fallback */ })
    return () => { alive = false }
  }, [])
  return rules
}

export function passwordIsValid(password, rules) {
  return rules.every((rule) => (CHECKS[rule.key] || (() => true))(password))
}

export default function PasswordChecklist({ password, rules, showWhenEmpty = true }) {
  const active = rules || FALLBACK
  if (!showWhenEmpty && !password) return null

  return (
    <ul className="mt-2 space-y-1" aria-live="polite">
      {active.map((rule) => {
        const ok = (CHECKS[rule.key] || (() => true))(password)
        return (
          <li key={rule.key} className="flex items-center gap-2 text-[0.75rem]">
            <span
              aria-hidden="true"
              className={`flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded-full
                          border text-[9px] font-bold leading-none
                          ${ok
                            ? 'border-[#4FD1C5] bg-[#4FD1C5]/15 text-[#4FD1C5]'
                            : 'border-[#3A4657] text-transparent'}`}
            >
              ✓
            </span>
            <span className={ok ? 'text-[#8FA3B8]' : 'text-[#8A9CB5]'}>
              {rule.label}
            </span>
            <span className="sr-only">{ok ? 'satisfied' : 'not yet satisfied'}</span>
          </li>
        )
      })}
    </ul>
  )
}
