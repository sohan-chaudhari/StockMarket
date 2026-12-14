import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import { StrictMode } from 'react'

/**
 * The refresh is single-flight (auth boot race).
 *
 * `POST /auth/refresh` ROTATES the token, and the server treats a second use of an already-rotated
 * token as a **replay** and revokes *every* token for that user. So two concurrent refreshes do not
 * merely waste a request — they **destroy the session**. Measured in a browser against the running app:
 *
 *     response → 200   ← boot refresh succeeded, rotating the token
 *     response → 200
 *     response → 401   ← the rotated token reused → treated as a REPLAY
 *     response → 401      → every token for the user is revoked
 *
 * There were two un-deduplicated paths (`AuthContext`'s boot effect and the `client` interceptor), so
 * this was not development-only: any 401 arriving during boot, or any two concurrent 401s, could sign
 * a user out.
 */

vi.mock('axios', () => {
  // `client.js` calls `axios.create(...)` at import time and then registers interceptors, so the mock
  // has to be a usable instance — not just a `post`.
  const instance = {
    get: vi.fn(() => Promise.resolve({ data: {} })),
    post: vi.fn(() => Promise.resolve({ data: {} })),
    delete: vi.fn(() => Promise.resolve({ data: {} })),
    interceptors: { request: { use: vi.fn() }, response: { use: vi.fn() } },
  }
  return {
    default: {
      post: vi.fn(() => Promise.resolve({ data: {} })),
      get: vi.fn(() => Promise.resolve({ data: {} })),
      create: vi.fn(() => instance),
    },
  }
})
vi.mock('./authChannel', () => ({ broadcastLogout: vi.fn(), onLogoutElsewhere: () => () => {} }))

import axios from 'axios'
import { refreshAccessToken, resetRefreshFlight } from './session'
import { AuthProvider } from '../context/AuthContext'
import { getAccessToken } from './tokenStore'

describe('one refresh, shared by every caller', () => {
  beforeEach(() => {
    axios.post.mockReset()
    resetRefreshFlight()
  })

  it('collapses concurrent refreshes into a SINGLE request', async () => {
    axios.post.mockResolvedValue({ data: { access_token: 'tok', user: { id: 1 } } })

    const results = await Promise.all([
      refreshAccessToken(), refreshAccessToken(), refreshAccessToken(),
    ])

    expect(axios.post).toHaveBeenCalledTimes(1)
    // Every caller gets the same answer…
    expect(results[0]).toBe(results[2])
    // …and the token is stored once, by the one place that owns it.
    expect(getAccessToken()).toBe('tok')
  })

  it('issues a NEW request once the previous one has settled (it is a flight, not a cache)', async () => {
    axios.post.mockResolvedValue({ data: { access_token: 'a', user: null } })
    await refreshAccessToken()
    await refreshAccessToken()
    expect(axios.post).toHaveBeenCalledTimes(2)
  })

  it('clears the flight on failure, so a later attempt is not wedged behind a rejected promise', async () => {
    axios.post.mockRejectedValueOnce(new Error('401'))
    await expect(refreshAccessToken()).rejects.toThrow()

    axios.post.mockResolvedValue({ data: { access_token: 'b', user: null } })
    await expect(refreshAccessToken()).resolves.toBeTruthy()
    expect(axios.post).toHaveBeenCalledTimes(2)
  })

  it("StrictMode's double-invoked boot effect produces exactly ONE refresh", async () => {
    // This is the bug, reproduced: React `StrictMode` mounts effects, cleans up and mounts again, so
    // BEFORE the single-flight fix this was two concurrent refreshes → replay → revoke.
    axios.post.mockResolvedValue({ data: { access_token: 'tok', user: { id: 7, email: 'a@b.c' } } })

    render(
      <StrictMode>
        <AuthProvider>
          <div>app</div>
        </AuthProvider>
      </StrictMode>,
    )

    await waitFor(() => expect(axios.post).toHaveBeenCalled())
    expect(axios.post).toHaveBeenCalledTimes(1)
    await waitFor(() => expect(screen.getByText('app')).toBeInTheDocument())
  })
})
