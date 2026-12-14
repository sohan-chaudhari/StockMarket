import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import SectionNav from './SectionNav'
import { COMPARE_SECTIONS } from '../../lib/compareSections'

describe('SectionNav', () => {
  beforeEach(() => {
    // jsdom has no IntersectionObserver
    if (!globalThis.IntersectionObserver) {
      globalThis.IntersectionObserver = class {
        observe() {}
        unobserve() {}
        disconnect() {}
      }
    }
  })

  it('renders an anchor per section', () => {
    render(<SectionNav />)
    for (const s of COMPARE_SECTIONS) {
      expect(screen.getByText(s.label)).toBeInTheDocument()
    }
    expect(screen.getByRole('navigation', { name: /comparison sections/i })).toBeInTheDocument()
  })

  it('scrolls to the target section on click', () => {
    const el = document.createElement('div')
    el.id = 'returns'
    el.scrollIntoView = vi.fn()
    document.body.appendChild(el)
    render(<SectionNav />)
    fireEvent.click(screen.getByText('Returns'))
    expect(el.scrollIntoView).toHaveBeenCalled()
    document.body.removeChild(el)
  })

  it('offers a print action when provided', () => {
    const onPrint = vi.fn()
    render(<SectionNav onPrint={onPrint} />)
    fireEvent.click(screen.getByText('Print / PDF'))
    expect(onPrint).toHaveBeenCalled()
  })
})
