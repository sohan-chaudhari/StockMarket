import { useEffect, useRef, useCallback } from 'react'

/**
 * Dialog — the one accessible modal primitive (CP-06).
 *
 * Why this exists: the audit's A-06/A-10 found `ConfirmModal` and `FullscreenPanel`
 * rendering overlays with **no `role="dialog"`, no focus trap and no focus
 * restore** — a keyboard user could Tab straight into the page behind the modal
 * and, once it closed, was dumped wherever the browser chose. Both now render
 * through this component, so the behaviour is defined once:
 *
 *  - `role="dialog"` + `aria-modal="true"` + a label (`aria-labelledby` when a
 *    title is provided, otherwise `aria-label`)
 *  - focus moves into the dialog on open and is **restored to the trigger** on close
 *  - Tab / Shift+Tab cycle inside the dialog (no escape into the background)
 *  - Escape closes (never on a `loading` dialog that must not be interrupted)
 *  - body scroll is locked while open
 *  - the backdrop is a close affordance by default (`closeOnBackdrop`), because
 *    every existing use is a confirm/expand overlay that already worked that way
 *
 * Deliberately NOT here: animation (the reference's dialogs are static surfaces,
 * and `prefers-reduced-motion` should not have to fight a spring), and any colour
 * decision — callers own their content.
 *
 *   <Dialog open={open} onClose={close} title="Delete strategy">
 *     …body…
 *   </Dialog>
 */

const FOCUSABLE = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
].join(',')

export default function Dialog({
  open,
  onClose,
  title,
  ariaLabel,
  children,
  labelledBy,
  closeOnBackdrop = true,
  closeOnEscape = true,
  restoreFocusRef,
  zIndex = 'var(--z-dialog)',
  containerStyle,
  panelStyle,
  panelClassName,
}) {
  const panelRef = useRef(null)
  const titleId = useRef(`dialog-title-${Math.random().toString(36).slice(2, 9)}`)

  const focusable = useCallback(() => {
    if (!panelRef.current) return []
    return Array.from(panelRef.current.querySelectorAll(FOCUSABLE)).filter(
      (el) => el.offsetParent !== null || el === document.activeElement,
    )
  }, [])

  // Open/close side effects: move focus in, lock scroll, restore focus on close.
  useEffect(() => {
    if (!open) return undefined

    const previousActive = document.activeElement
    const previousOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'

    // Focus the first real control; fall back to the panel itself so the dialog
    // is announced immediately even when it contains no focusable child.
    const raf = requestAnimationFrame(() => {
      const items = focusable()
      if (items.length) items[0].focus()
      else if (panelRef.current) {
        panelRef.current.setAttribute('tabindex', '-1')
        panelRef.current.focus()
      }
    })

    return () => {
      cancelAnimationFrame(raf)
      document.body.style.overflow = previousOverflow
      // Prefer an explicit trigger when the caller supplies one: the element that
      // OPENED the dialog is sometimes a menu item that unmounts as the menu
      // closes (the account menu does exactly that), and restoring to a detached
      // node silently drops focus on <body>.
      const explicit = restoreFocusRef && restoreFocusRef.current
      const target = explicit || previousActive
      if (target && typeof target.focus === 'function' && document.contains(target)) {
        target.focus()
      }
    }
  }, [open, focusable, restoreFocusRef])

  useEffect(() => {
    if (!open) return undefined

    const onKeyDown = (e) => {
      if (e.key === 'Escape' && closeOnEscape) {
        e.preventDefault()
        e.stopPropagation()
        onClose?.()
        return
      }
      if (e.key !== 'Tab') return

      // Trap: cycle between the first and last focusable element.
      const items = focusable()
      if (items.length === 0) {
        e.preventDefault()
        return
      }
      const first = items[0]
      const last = items[items.length - 1]
      const active = document.activeElement
      const inside = panelRef.current?.contains(active)

      if (!inside) {
        e.preventDefault()
        first.focus()
      } else if (e.shiftKey && active === first) {
        e.preventDefault()
        last.focus()
      } else if (!e.shiftKey && active === last) {
        e.preventDefault()
        first.focus()
      }
    }

    // Capture phase: a dialog must win over page-level shortcut handlers
    // (the analytics shell listens for [ ] / ? on window).
    document.addEventListener('keydown', onKeyDown, true)
    return () => document.removeEventListener('keydown', onKeyDown, true)
  }, [open, onClose, closeOnEscape, focusable])

  if (!open) return null

  const hasTitle = Boolean(title)
  const labelProps = labelledBy
    ? { 'aria-labelledby': labelledBy }
    : hasTitle
      ? { 'aria-labelledby': titleId.current }
      : { 'aria-label': ariaLabel || 'Dialog' }

  return (
    <div
      style={{
        position: 'fixed',
        inset: 0,
        zIndex,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        background: 'rgba(0, 0, 0, 0.65)',
        backdropFilter: 'blur(3px)',
        ...containerStyle,
      }}
      onMouseDown={(e) => {
        if (closeOnBackdrop && e.target === e.currentTarget) onClose?.()
      }}
    >
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        {...labelProps}
        className={panelClassName}
        style={{ outline: 'none', ...panelStyle }}
      >
        {hasTitle ? (
          <span id={titleId.current} hidden>{title}</span>
        ) : null}
        {children}
      </div>
    </div>
  )
}
