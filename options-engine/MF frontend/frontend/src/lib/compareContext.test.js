import { describe, it, expect, vi } from 'vitest'
import {
  setCompareContext, clearCompareContext, getCompareContext, subscribeCompareContext,
} from './compareContext'

describe('compareContext store', () => {
  it('publishes a context with at least two funds', () => {
    clearCompareContext()
    setCompareContext({ schemeCodes: ['A', 'B'], names: ['Alpha', 'Beta'], questions: ['q'] })
    expect(getCompareContext().schemeCodes).toEqual(['A', 'B'])
  })

  it('refuses to publish a context with fewer than two funds', () => {
    clearCompareContext()
    setCompareContext({ schemeCodes: ['A'] })
    expect(getCompareContext()).toBeNull()
  })

  it('notifies subscribers on set and clear', () => {
    clearCompareContext()
    const spy = vi.fn()
    const unsub = subscribeCompareContext(spy)
    setCompareContext({ schemeCodes: ['A', 'B'] })
    clearCompareContext()
    expect(spy).toHaveBeenCalledTimes(2)
    unsub()
    setCompareContext({ schemeCodes: ['A', 'B'] })
    expect(spy).toHaveBeenCalledTimes(2)
  })
})
