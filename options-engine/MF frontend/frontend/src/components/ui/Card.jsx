/**
 * Card — **deprecated; `Panel` is the canonical surface** (UI-11).
 *
 * `Card`/`CardHeader`/`CardContent`/`CardTitle` were a second card family exported from the same barrel
 * as `Panel`, with no rule for which to use — so "which card?" had no answer. Auditing every call site
 * showed the app uses **none of them** (the only reference is this module's own test), which makes the
 * multiplicity a trap rather than a choice. The members are kept so nothing breaks if a page adopts
 * them, but they now render the **same `.glassy` treatment as `Panel`**, so there is one surface either
 * way. New work should use `Panel`.
 */
export function Card({ children, className = '', hover = true, onClick }) {
  // When a Card is clickable it must also be reachable and activatable by keyboard, not just by
  // mouse. Without this a keyboard or screen-reader user simply cannot open it — the card looks
  // interactive and is not. `role="button"` + `tabIndex` + Enter/Space is the minimal correct fix
  // (found by scripts/a11y_scan.py).
  const interactive = typeof onClick === 'function'
  const onKeyDown = interactive
    ? (e) => {
        if (e.key === 'Enter' || e.key === ' ' || e.key === 'Spacebar') {
          e.preventDefault()   // stop the page scrolling on Space
          onClick(e)
        }
      }
    : undefined

  return (
    <div
      onClick={onClick}
      onKeyDown={onKeyDown}
      role={interactive ? 'button' : undefined}
      tabIndex={interactive ? 0 : undefined}
      className={`glassy rounded-xl ${hover ? 'card-hover' : ''} ${interactive ? 'cursor-pointer' : ''} ${className}`}
    >
      {children}
    </div>
  )
}

export function CardHeader({ children, className = '' }) {
  return <div className={`px-5 pt-4 pb-2 ${className}`}>{children}</div>
}

export function CardContent({ children, className = '' }) {
  return <div className={`px-5 py-3 ${className}`}>{children}</div>
}

export function CardTitle({ children, className = '' }) {
  return <h3 className={`text-sm font-semibold text-[#94A3B8] tracking-wide uppercase ${className}`}>{children}</h3>
}
