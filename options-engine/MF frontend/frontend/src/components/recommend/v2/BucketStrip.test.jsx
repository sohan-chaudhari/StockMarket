import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import BucketStrip from './BucketStrip'

const BUCKETS = [
  { tag: 'RET15', risk: 20, dna: { risk_score: 20 }, funds: [{ fund_name: 'A' }] },
  { tag: 'RET15', risk: 80, dna: { risk_score: 80 }, funds: [{ fund_name: 'B' }] },
  { tag: 'WW5', risk: 20, dna: { risk_score: 20 }, funds: [{ fund_name: 'C' }] },
]

describe('BucketStrip', () => {
  it('marks only the clicked bucket as pressed and names it for assistive tech', () => {
    const onSelect = vi.fn()
    render(<BucketStrip buckets={BUCKETS} onSelect={onSelect} />)
    const first = screen.getByRole('button', { name: 'RET15 bucket, risk 20, top fund A' })
    const second = screen.getByRole('button', { name: 'RET15 bucket, risk 80, top fund B' })
    fireEvent.click(second)
    expect(onSelect).toHaveBeenCalledWith(BUCKETS[1])
    expect(second).toHaveAttribute('aria-pressed', 'true')
    expect(first).toHaveAttribute('aria-pressed', 'false')
  })
})
