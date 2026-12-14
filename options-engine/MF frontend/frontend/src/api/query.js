import client from './client'
import { getAccessToken } from '../lib/tokenStore'

const BASE_URL = import.meta.env.VITE_API_URL || 'http://localhost:5000/api/v1'

export const sendNLQuery = (query, context = {}) =>
  client.post('/query/', { query, context })

export const getAssistantHistory = (limit = 10) =>
  client.get('/assistant/history', { params: { limit } })

export const clearAssistantHistory = () => client.delete('/assistant/history')

/**
 * Today's remaining AI answers, plus the real token spend behind them.
 *
 * The backend caps the LLM at 5 answers/day per user and fails CLOSED, so the panel asks
 * before the user types rather than letting them discover the wall with a 429.
 */
export const getAssistantQuota = () => client.get('/assistant/quota')

/**
 * Stream the assistant over SSE (fetch + ReadableStream so we can send a POST
 * body, an Authorization header and abort). Calls `onEvent` for each typed
 * server event: meta | status | tool_call | tool_result | token | done | error.
 */
export async function sendNLQueryStream(query, context = {}, { signal, onEvent } = {}) {
  // The access token lives in memory now (ADR-066), not in localStorage. The stream is a raw
  // `fetch` rather than an axios call, so it reads the shared store directly.
  const token = getAccessToken()
  const res = await fetch(`${BASE_URL}/query/stream`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify({ query, context }),
    signal,
  })

  if (!res.ok || !res.body) {
    let message = 'The assistant is unavailable right now.'
    try {
      const payload = await res.json()
      // Prefer the human-readable `message`. The quota refusal returns
      // `{error: 'llm_quota_exceeded', message: '...5 AI answers...'}`, and showing the
      // machine code to a user would explain nothing.
      if (payload?.message || payload?.error) message = payload.message || payload.error
    } catch {
      /* non-JSON error body — keep the default message */
    }
    throw new Error(message)
  }

  const reader = res.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''

  for (;;) {
    const { value, done } = await reader.read()
    if (done) break
    buffer += decoder.decode(value, { stream: true })
    let idx
    while ((idx = buffer.indexOf('\n\n')) !== -1) {
      const raw = buffer.slice(0, idx)
      buffer = buffer.slice(idx + 2)
      const line = raw.split('\n').find((l) => l.startsWith('data: '))
      if (!line) continue
      let event
      try {
        event = JSON.parse(line.slice(6))
      } catch {
        continue
      }
      onEvent?.(event)
    }
  }
}
