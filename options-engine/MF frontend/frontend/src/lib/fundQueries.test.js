import { describe, expect, it } from 'vitest'
import { RETRY_ONLY_TRANSIENT, peerAnalysisStatus } from './fundQueries'

/**
 * The `/peer-analysis` storm: a 422 is a state (`BELOW_MIN_PEERS`), not a transient
 * failure. Retrying it, and refetching on every remount, multiplied one refusal into
 * hundreds of requests.
 */
describe('fund query retry policy', () => {
  it('does not retry a 4xx state', () => {
    expect(RETRY_ONLY_TRANSIENT(0, { response: { status: 422 } })).toBe(false)
    expect(RETRY_ONLY_TRANSIENT(0, { response: { status: 404 } })).toBe(false)
    expect(RETRY_ONLY_TRANSIENT(0, { response: { status: 403 } })).toBe(false)
  })

  it('retries a transient failure exactly once', () => {
    expect(RETRY_ONLY_TRANSIENT(0, { response: { status: 500 } })).toBe(true)
    expect(RETRY_ONLY_TRANSIENT(1, { response: { status: 500 } })).toBe(false)
    expect(RETRY_ONLY_TRANSIENT(0, new Error('network'))).toBe(true)
  })
})

describe('peer analysis status', () => {
  it('maps BELOW_MIN_PEERS to a terminal "below" state', () => {
    const q = {
      isLoading: false,
      isSuccess: false,
      data: undefined,
      error: { response: { status: 422, data: { code: 'BELOW_MIN_PEERS' } } },
    }
    expect(peerAnalysisStatus(q)).toBe('below')
  })
})
