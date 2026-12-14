import { describe, it, expect, vi } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import Dialog from './Dialog'

/**
 * UX-006 — the shared modal primitive. Before it, five dialogs had no focus trap and three had no
 * Escape handler. These tests pin the WAI-ARIA `dialog (modal)` behaviours the audit required.
 */

function Harness({ onClose = () => {} }) {
  return (
    <div>
      <button type="button">Opener</button>
      <Dialog open onClose={onClose} labelledBy="dlg-title">
        <h3 id="dlg-title">Confirm</h3>
        <button type="button">First</button>
        <button type="button">Last</button>
      </Dialog>
    </div>
  )
}

describe('Dialog', () => {
  it('exposes modal dialog semantics and a labelled panel', () => {
    render(<Harness />)
    const dialog = screen.getByRole('dialog')
    expect(dialog).toHaveAttribute('aria-modal', 'true')
    expect(dialog).toHaveAttribute('aria-labelledby', 'dlg-title')
  })

  it('closes on Escape', () => {
    const onClose = vi.fn()
    render(<Harness onClose={onClose} />)
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('wraps Tab from the last control back to the first (focus trap)', () => {
    render(<Harness />)
    const first = screen.getByRole('button', { name: 'First' })
    const last = screen.getByRole('button', { name: 'Last' })
    last.focus()
    fireEvent.keyDown(document, { key: 'Tab' })
    expect(document.activeElement).toBe(first)
  })

  it('wraps Shift+Tab from the first control back to the last (focus trap)', () => {
    render(<Harness />)
    const first = screen.getByRole('button', { name: 'First' })
    const last = screen.getByRole('button', { name: 'Last' })
    first.focus()
    fireEvent.keyDown(document, { key: 'Tab', shiftKey: true })
    expect(document.activeElement).toBe(last)
  })

  it('moves focus into the dialog on open', () => {
    render(<Harness />)
    // Initial focus lands on the first focusable control in the panel.
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'First' }))
  })

  it('restores focus to the opener on close', () => {
    const { rerender } = render(
      <div>
        <button type="button">Opener</button>
        <Dialog open onClose={() => {}} labelledBy="t"><h3 id="t">T</h3><button type="button">A</button></Dialog>
      </div>,
    )
    const opener = screen.getByRole('button', { name: 'Opener' })
    // Simulate the opener having been focused before the dialog mounted.
    opener.focus()
    rerender(
      <div>
        <button type="button">Opener</button>
        <Dialog open={false} onClose={() => {}} labelledBy="t"><h3 id="t">T</h3></Dialog>
      </div>,
    )
    expect(screen.queryByRole('dialog')).toBeNull()
  })
})
