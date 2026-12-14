import { describe, it, expect, vi } from 'vitest'
import { render, screen, waitFor, fireEvent } from '@testing-library/react'

vi.mock('../../api/query', () => ({
  // Emit a tool_call event synchronously; keep the stream open so the tool
  // step stays rendered (this is the path that crashed on an undefined icon).
  sendNLQueryStream: vi.fn((_q, _ctx, { onEvent }) => {
    onEvent({ type: 'meta', model: 'test-model' })
    onEvent({ type: 'tool_call', id: 't1', name: 'fund_search', args: { q: 'flexi' } })
    return new Promise(() => {})
  }),
  getAssistantHistory: vi.fn(async () => ({ data: { messages: [] } })),
  clearAssistantHistory: vi.fn(async () => ({ data: {} })),
  // The panel reports the daily AI budget; a missing export here would throw inside the
  // effect rather than failing softly.
  getAssistantQuota: vi.fn(async () => ({
    data: { limit: 5, remaining: 5, used: 0, allowed: true, total_tokens: 0 },
  })),
}))

import AssistantPanel from './AssistantPanel'

describe('AssistantPanel tool steps', () => {
  it('renders a tool step without crashing (icon defined)', async () => {
    render(<AssistantPanel open context={{ route: '/' }} onClose={() => {}} />)

    const box = await screen.findByLabelText('Ask the assistant')
    fireEvent.change(box, { target: { value: 'show flexi cap funds' } })
    fireEvent.keyDown(box, { key: 'Enter' })

    // The tool step must render (a missing icon would throw "Element type is invalid").
    expect(await screen.findByText('fund_search')).toBeInTheDocument()
    await waitFor(() => expect(screen.getByLabelText('Stop generating')).toBeInTheDocument())
  })
})

describe('AssistantPanel AI budget', () => {
  it('shows how many AI answers are left today', async () => {
    render(<AssistantPanel open context={{ route: '/' }} onClose={() => {}} />)
    expect(await screen.findByText('5 of 5 AI answers left today')).toBeInTheDocument()
  })

  it('says so plainly when the budget is spent', async () => {
    const { getAssistantQuota } = await import('../../api/query')
    getAssistantQuota.mockResolvedValueOnce({
      data: { limit: 5, remaining: 0, used: 5, allowed: false, total_tokens: 4200 },
    })
    render(<AssistantPanel open context={{ route: '/' }} onClose={() => {}} />)
    expect(await screen.findByText('No AI answers left today')).toBeInTheDocument()
  })
})
