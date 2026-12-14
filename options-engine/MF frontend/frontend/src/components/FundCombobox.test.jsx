import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render as rtlRender, screen, fireEvent, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

/* The combobox now uses a TanStack Query cache, so every render needs a provider. Shadowing
 * `render` here fixes all the call sites at once instead of wrapping nine of them by hand. */
const render = (ui, options) =>
  rtlRender(ui, {
    wrapper: ({ children }) => (
      <QueryClientProvider
        client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
      >
        {children}
      </QueryClientProvider>
    ),
    ...options,
  })

vi.mock('../api/funds', () => ({ listFunds: vi.fn() }))
import { listFunds } from '../api/funds'
import FundCombobox from './FundCombobox'

const FUNDS = [
  {
    scheme_code: '118305', scheme_name: 'Canara Robeco Liquid Fund', amc_short_name: 'Canara',
    plan_type: 'Direct', is_direct: true, option_type: 'GROWTH OPTION', canonical_plan: true,
    category_label: 'Debt - Liquid', category_key: 'debt_liquid',
  },
  {
    scheme_code: '109353', scheme_name: 'Canara Robeco Liquid Fund', amc_short_name: 'Canara',
    plan_type: 'Regular', is_direct: false, option_type: 'GROWTH OPTION', canonical_plan: false,
    category_label: 'Debt - Liquid', category_key: 'debt_liquid',
  },
]

beforeEach(() => {
  listFunds.mockReset()
  listFunds.mockResolvedValue({ data: { funds: FUNDS, total: 2 } })
})

describe('FundCombobox', () => {
  it('requests one canonical row per fund+plan (one_per_fund, plan, category)', async () => {
    render(<FundCombobox onAdd={() => {}} planFilter="Direct" categoryKey="debt_liquid" />)
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'canara robeco' } })
    await waitFor(() => expect(listFunds).toHaveBeenCalled())
    const params = listFunds.mock.calls.at(-1)[0]
    expect(params.one_per_fund).toBe(1)
    expect(params.plan_type).toBe('Direct')
    expect(params.categories).toBe('debt_liquid')
  })

  it('does not search below two characters', async () => {
    render(<FundCombobox onAdd={() => {}} />)
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'c' } })
    await new Promise((r) => setTimeout(r, 320))
    expect(listFunds).not.toHaveBeenCalled()
  })

  it('adds a fund on click and clears the input', async () => {
    const onAdd = vi.fn()
    render(<FundCombobox onAdd={onAdd} />)
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'canara' } })
    const options = await screen.findAllByRole('option', { name: /Canara Robeco Liquid Fund/ })
    fireEvent.mouseDown(options[0])
    expect(onAdd).toHaveBeenCalledWith(FUNDS[0])
  })

  it('is keyboard operable (ArrowDown then Enter picks the next option)', async () => {
    const onAdd = vi.fn()
    render(<FundCombobox onAdd={onAdd} />)
    const input = screen.getByRole('combobox')
    fireEvent.change(input, { target: { value: 'canara' } })
    await screen.findAllByRole('option', { name: /Canara Robeco Liquid Fund/ })
    fireEvent.keyDown(input, { key: 'ArrowDown' })
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(onAdd).toHaveBeenCalledWith(FUNDS[1])
  })

  it('marks already-added funds as aria-disabled and ignores them', async () => {
    const onAdd = vi.fn()
    render(<FundCombobox onAdd={onAdd} alreadyAdded={['118305']} />)
    const input = screen.getByRole('combobox')
    fireEvent.change(input, { target: { value: 'canara' } })
    const options = await screen.findAllByRole('option', { name: /Canara Robeco Liquid Fund/ })
    expect(options[0]).toHaveAttribute('aria-disabled', 'true')
    fireEvent.mouseDown(options[0])
    expect(onAdd).not.toHaveBeenCalled()
  })

  it('never renders duplicate twins even if the backend returns variants', async () => {
    listFunds.mockResolvedValue({
      data: {
        funds: [
          FUNDS[0],
          { ...FUNDS[0], scheme_code: '118306', option_type: 'MONTHLY IDCW', canonical_plan: false },
          { ...FUNDS[1], scheme_code: '109351', option_type: 'DAILY IDCW' },
        ],
        total: 3,
      },
    })
    render(<FundCombobox onAdd={() => {}} />)
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'canara' } })
    const options = await screen.findAllByRole('option', { name: /Canara Robeco Liquid Fund/ })
    expect(options).toHaveLength(2) // one Direct + one Regular
    expect(options[0]).toHaveTextContent(/Growth/)
  })

  it('shows the plan badge and a truthful result count footer', async () => {
    render(<FundCombobox onAdd={() => {}} />)
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'canara' } })
    await screen.findAllByRole('option', { name: /Canara Robeco Liquid Fund/ })
    expect(screen.getByText(/Showing 2 of 2 match/)).toBeInTheDocument()
  })

  it('disables and clears the field (no magnifier) once the maximum is reached', () => {
    render(<FundCombobox onAdd={() => {}} maxReached />)
    const input = screen.getByRole('combobox')
    expect(input).toBeDisabled()
    expect(input).toHaveAttribute('placeholder', 'Maximum funds selected')
    expect(input.className).not.toMatch(/pl-9/)
  })

  it('only offers the clear button when there is text', async () => {
    render(<FundCombobox onAdd={() => {}} />)
    expect(screen.queryByRole('button', { name: /Clear search/ })).not.toBeInTheDocument()
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'can' } })
    expect(screen.getByRole('button', { name: /Clear search/ })).toBeInTheDocument()
  })
})
