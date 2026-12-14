import { useEffect, useRef } from 'react'

/**
 * Dialog — the ONE accessible modal primitive.
 *
 * Why this exists (UX-006): before it, three dialogs had no Escape handler and **five** had neither a
 * focus trap nor focus restoration (the account-delete dialog among them). A keyboard or
 * screen-reader user could Tab behind the overlay, act on obscured page content, and lose their
 * place when the dialog closed. This implements the W3C WAI-ARIA Authoring Practices
 * `dialog (modal)` pattern: `role="dialog"` + `aria-modal`, an initial focus target, a Tab/Shift+Tab
 * cycle contained to the panel, Escape to dismiss, and focus returned to the element that opened it.
 */

const FOCUSABLE = [
  'a[href]',
  'button:not([disabled])',
  'textarea:not([disabled])',
  'input:not([disabled])',
  'select:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
].join(',')

export default function Dialog({
  open,
  onClose,
  labelledBy,
  describedBy,
  children,
  className = '',
  panelClassName = '',
  initialFocusRef,
  closeOnBackdrop = true,
  /**
   * `scrollable` is for dialogs taller than the viewport (the holdings form). It top-aligns the panel
   * and lets the overlay scroll, instead of the panel being clipped — and it keeps that switch out of
   * the caller's hands, because class-order between `items-start` and `items-center` is decided by
   * Tailwind's output order, not by the order they are written in.
   */
  scrollable = false,
}) {
  const panelRef = useRef(null)
  const restoreRef = useRef(null)
  // Keep the latest onClose without re-running the effect (which would refocus on every render).
  const onCloseRef = useRef(onClose)
  onCloseRef.current = onClose

  useEffect(() => {
    if (!open) return undefined

    restoreRef.current = typeof document !== 'undefined' ? document.activeElement : null
    const panel = panelRef.current

    // Initial focus: an explicit target, else the first focusable control, else the panel itself.
    const target = initialFocusRef?.current || panel?.querySelector(FOCUSABLE) || panel
    try {
      target?.focus?.()
    } catch {
      /* focus can throw for a detached node; never fatal */
    }

    const handleKeyDown = (event) => {
      if (event.key === 'Escape') {
        event.stopPropagation()
        onCloseRef.current?.()
        return
      }
      if (event.key !== 'Tab' || !panel) return
      // "Visible" is judged without layout (jsdom has none, and `offsetParent` is null there):
      // a control is skipped only when it is explicitly hidden.
      const nodes = Array.from(panel.querySelectorAll(FOCUSABLE)).filter((node) => {
        if (node.hasAttribute('hidden')) return false
        if (node.getAttribute('aria-hidden') === 'true') return false
        if (node.style && node.style.display === 'none') return false
        return true
      })
      if (nodes.length === 0) {
        event.preventDefault()
        panel.focus()
        return
      }
      const first = nodes[0]
      const last = nodes[nodes.length - 1]
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault()
        last.focus()
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault()
        first.focus()
      }
    }

    document.addEventListener('keydown', handleKeyDown, true)
    return () => {
      document.removeEventListener('keydown', handleKeyDown, true)
      // Restore focus to whatever opened the dialog.
      try {
        restoreRef.current?.focus?.()
      } catch {
        /* the opener may be gone (route change); nothing to restore */
      }
    }
  }, [open, initialFocusRef])

  if (!open) return null

  return (
    <div
      className={`fixed inset-0 flex justify-center px-4 ${scrollable ? 'items-start overflow-y-auto py-4 sm:items-center' : 'items-center'} ${className}`}
      role="dialog"
      aria-modal="true"
      aria-labelledby={labelledBy}
      aria-describedby={describedBy}
      // UI-33: this was `z-50`, which put every modal BELOW the mobile drawer (--z-drawer: 90) and on
      // the same tier as the comparison's column picker. The scale exists now; the dialog sits on it.
      style={{ zIndex: 'var(--z-dialog)' }}
    >
      {closeOnBackdrop && (
        <button
          type="button"
          aria-label="Close dialog"
          tabIndex={-1}
          className="absolute inset-0 cursor-default bg-[rgba(0,0,0,0.6)]"
          onClick={() => onCloseRef.current?.()}
        />
      )}
      <div ref={panelRef} tabIndex={-1} className={`glassy relative w-full max-w-sm rounded-xl p-5 ${panelClassName}`}>
        {children}
      </div>
    </div>
  )
}
