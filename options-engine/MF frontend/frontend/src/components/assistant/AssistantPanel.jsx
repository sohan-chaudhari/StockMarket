import { useCallback, useEffect, useRef, useState } from 'react'
import {
  WarningCircle,
  BookOpen,
  Check,
  ClockCounterClockwise,
  CircleNotch,
  ArrowsClockwise,
  PaperPlaneTilt,
  Square,
  Trash,
  Wrench,
  X,
  MagnifyingGlass,
} from '../../components/icons'
import { sendNLQueryStream, getAssistantHistory, clearAssistantHistory, getAssistantQuota } from '../../api/query'
import DisclosureNote from '../DisclosureNote'
import Loader from '../ui/Loader'
import AnswerCard from './AnswerCard'
import Prose from './Prose'

const CHAT_CACHE_KEY = 'leveraged.assistant_chat'

let idCounter = 0
const nextId = () => {
  idCounter += 1
  return `assistant-msg-${idCounter}`
}

const DEFAULT_PROMPTS = [
  'Show low-cost large cap funds',
  'Best flexi cap funds by Sharpe ratio',
  'What is the Sharpe ratio?',
  'Highest 5-year return equity funds',
]

function contextLabel(context) {
  const entity = context && context.entity ? context.entity : null
  if (entity && entity.type === 'compare' && Array.isArray(entity.names) && entity.names.length) {
    return `${entity.names.length} funds: ${entity.names.join(' · ')}`
  }
  if (entity && entity.name) return entity.name
  if (entity && entity.scheme_code) return `Fund ${entity.scheme_code}`
  if (entity && entity.id) return String(entity.id)
  if (context && context.category) return context.category
  return null
}

function toolIcon(name) {
  if (name === 'fund_search' || name === 'keyword_search') return MagnifyingGlass
  if (name === 'methodology_lookup') return BookOpen
  return Wrench
}

function argSummary(args) {
  if (!args || typeof args !== 'object') return ''
  const parts = []
  if (args.filters && typeof args.filters === 'object') {
    for (const [key, value] of Object.entries(args.filters)) {
      if (value === null || value === undefined) continue
      if (Array.isArray(value) && value.length === 0) continue
      parts.push(`${key}=${Array.isArray(value) ? value.join(',') : value}`)
    }
  }
  if (args.sort_by) parts.push(`sort_by=${args.sort_by}`)
  if (args.topic) parts.push(String(args.topic).slice(0, 48))
  if (args.q) parts.push(String(args.q).slice(0, 48))
  return parts.join(' · ')
}

function readChatCache() {
  try {
    const raw = localStorage.getItem(CHAT_CACHE_KEY)
    const arr = raw ? JSON.parse(raw) : []
    return Array.isArray(arr) ? arr : []
  } catch {
    return []
  }
}

function writeChatCache(messages) {
  try {
    const slim = (messages || []).slice(-20).map((m) => ({
      role: m.role,
      text: m.text || '',
      result: m.result || null,
    }))
    localStorage.setItem(CHAT_CACHE_KEY, JSON.stringify(slim))
  } catch {
    /* quota / private mode — cache is best-effort */
  }
}

function cacheToMessages(rows) {
  return (rows || []).map((m) =>
    m.role === 'user'
      ? { id: nextId(), role: 'user', text: m.text || '' }
      : { id: nextId(), role: 'assistant', text: m.text || '', result: m.result || null, streaming: false },
  )
}

function apiRowsToCache(rows) {
  return (rows || []).map((m) => ({
    role: m.role,
    text: m.content || '',
    result: m.role === 'assistant' ? (m.meta && m.meta.result) || null : null,
  }))
}

/** Grok/ChatGPT-style streaming: paragraphs appear as tokens arrive (no cursor). */
function StreamingText({ text }) {
  return <Prose text={text} />
}

function StreamSteps({ phases, tools, streaming }) {
  // Transient "thinking" only while the model works — no summary line afterwards.
  if (!streaming) return null
  const currentPhase = phases && phases.length ? phases[phases.length - 1] : null

  return (
    <div className="assistant-steps">
      <div className="assistant-thinking">
        <CircleNotch size={13} className="assistant-spin" aria-hidden="true" />
        <span>{currentPhase?.label || 'Thinking'}…</span>
      </div>
      {tools && tools.length > 0 && (
        <ol className="assistant-steps-list">
          {tools.map((tool) => {
            const Icon = toolIcon(tool.name)
            return (
              <li key={tool.id} className="assistant-step">
                <span className={`assistant-step-icon assistant-step-icon--${tool.status}`}>
                  {tool.status === 'running' ? (
                    <CircleNotch size={12} className="assistant-spin" aria-hidden="true" />
                  ) : (
                    <Icon size={12} aria-hidden="true" />
                  )}
                </span>
                <span className="assistant-step-body">
                  <span className="assistant-step-name">{tool.name}</span>
                  {tool.argsSummary && <span className="assistant-step-args">{tool.argsSummary}</span>}
                </span>
                <span className={`assistant-step-status assistant-step-status--${tool.status}`}>
                  {tool.status === 'running' ? (
                    'running'
                  ) : (
                    <>
                      <Check size={11} aria-hidden="true" />
                      {tool.duration_ms != null ? `${tool.duration_ms}ms` : 'done'}
                    </>
                  )}
                </span>
              </li>
            )
          })}
        </ol>
      )}
    </div>
  )
}

export default function AssistantPanel({ open, onClose, context }) {
  const [messages, setMessages] = useState([])
  const [input, setInput] = useState('')
  const [streaming, setStreaming] = useState(false)
  const [model, setModel] = useState('')
  const [retrieving, setRetrieving] = useState(false)
  const [quota, setQuota] = useState(null)
  const lastQueryRef = useRef('')
  const abortRef = useRef(null)
  const dialogRef = useRef(null)
  const transcriptRef = useRef(null)
  const textareaRef = useRef(null)
  const tokenBufRef = useRef('')
  const rafRef = useRef(0)
  const onCloseRef = useRef(onClose)
  useEffect(() => {
    onCloseRef.current = onClose
  }, [onClose])

  // Today's remaining AI answers. Refetched whenever the conversation grows so the count
  // stays honest after each answer. The backend enforces the limit; this only reports it.
  useEffect(() => {
    if (!open) return
    let cancelled = false
    getAssistantQuota()
      .then((res) => { if (!cancelled) setQuota(res.data) })
      .catch(() => { if (!cancelled) setQuota(null) })
    return () => { cancelled = true }
  }, [open, messages.length])

  const patchLast = useCallback((patch) => {
    setMessages((prev) => {
      if (!prev.length) return prev
      const last = prev[prev.length - 1]
      if (!last || last.role !== 'assistant') return prev
      const copy = [...prev]
      copy[copy.length - 1] = typeof patch === 'function' ? patch(last) : { ...last, ...patch }
      return copy
    })
  }, [])

  const flushTokens = useCallback(() => {
    rafRef.current = 0
    const buf = tokenBufRef.current
    if (!buf) return
    tokenBufRef.current = ''
    patchLast((last) => ({ ...last, text: (last.text || '') + buf }))
  }, [patchLast])

  const runQuery = useCallback(
    async (query) => {
      const q = String(query || '').trim()
      if (!q || streaming) return
      lastQueryRef.current = q
      setInput('')
      setMessages((prev) => [
        ...prev,
        { id: nextId(), role: 'user', text: q },
        { id: nextId(), role: 'assistant', streaming: true, phases: [], tools: [], text: '', result: null },
      ])
      setStreaming(true)
      const controller = new AbortController()
      abortRef.current = controller

      const handleEvent = (ev) => {
        if (ev.type === 'meta') {
          setModel(ev.model || '')
        } else if (ev.type === 'status') {
          patchLast((last) => ({ ...last, phases: [...last.phases, { phase: ev.phase, label: ev.label }] }))
        } else if (ev.type === 'tool_call') {
          patchLast((last) => ({
            ...last,
            tools: [...last.tools, { id: ev.id || nextId(), name: ev.name, argsSummary: argSummary(ev.args), status: 'running' }],
          }))
        } else if (ev.type === 'tool_result') {
          patchLast((last) => ({
            ...last,
            tools: last.tools.map((t) =>
              t.id === ev.id ? { ...t, status: ev.status || 'ok', summary: ev.summary, duration_ms: ev.duration_ms } : t,
            ),
          }))
        } else if (ev.type === 'token') {
          tokenBufRef.current += ev.text || ''
          if (!rafRef.current) rafRef.current = requestAnimationFrame(flushTokens)
        } else if (ev.type === 'done') {
          if (rafRef.current) {
            cancelAnimationFrame(rafRef.current)
            rafRef.current = 0
          }
          const buf = tokenBufRef.current
          tokenBufRef.current = ''
          patchLast((last) => ({ ...last, streaming: false, text: (last.text || '') + buf, result: ev.result }))
        } else if (ev.type === 'error') {
          patchLast((last) => ({ ...last, streaming: false, error: ev.message || 'Something went wrong.' }))
        }
      }

      // Never let a malformed event throw out of the stream loop (which would
      // otherwise surface as an unhandled error while the panel is mounted).
      const onEvent = (ev) => {
        try {
          handleEvent(ev)
        } catch (err) {
          if (import.meta.env.DEV) console.error('assistant event handler failed', err)
        }
      }

      try {
        await sendNLQueryStream(q, context, { signal: controller.signal, onEvent })
        patchLast((last) => (last.streaming ? { ...last, streaming: false } : last))
      } catch (err) {
        if (err?.name === 'AbortError') {
          patchLast((last) => ({ ...last, streaming: false, stopped: true }))
        } else {
          patchLast((last) => ({ ...last, streaming: false, error: err?.message || 'Something went wrong. Please try again.' }))
        }
      } finally {
        abortRef.current = null
        setStreaming(false)
      }
    },
    [streaming, context, patchLast, flushTokens],
  )

  const stop = useCallback(() => {
    abortRef.current?.abort()
  }, [])

  const send = useCallback((query) => runQuery(typeof query === 'string' ? query : input), [runQuery, input])

  const retry = useCallback(() => {
    if (streaming || !lastQueryRef.current) return
    setMessages((prev) => {
      const copy = [...prev]
      while (copy.length && copy[copy.length - 1].role === 'assistant') copy.pop()
      if (copy.length && copy[copy.length - 1].role === 'user') copy.pop()
      return copy
    })
    runQuery(lastQueryRef.current)
  }, [streaming, runQuery])

  const loadHistory = useCallback(async () => {
    setRetrieving(true)
    try {
      const { data } = await getAssistantHistory(10)
      const rows = apiRowsToCache(data?.messages || [])
      writeChatCache(rows)
      setMessages(cacheToMessages(rows))
    } catch {
      /* history is best-effort */
    } finally {
      setRetrieving(false)
    }
  }, [])

  const clearHistory = useCallback(async () => {
    setMessages([])
    try {
      localStorage.removeItem(CHAT_CACHE_KEY)
    } catch {
      /* ignore */
    }
    try {
      await clearAssistantHistory()
    } catch {
      /* ignore */
    }
  }, [])

  // Instant restore from the browser cache, then refresh from the server.
  useEffect(() => {
    if (!open) return undefined
    setMessages(cacheToMessages(readChatCache()))
    let cancelled = false
    setRetrieving(true)
    getAssistantHistory(10)
      .then(({ data }) => {
        if (cancelled) return
        const rows = apiRowsToCache(data?.messages || [])
        writeChatCache(rows)
        setMessages(cacheToMessages(rows))
      })
      .catch(() => {})
      .finally(() => {
        if (!cancelled) setRetrieving(false)
      })
    return () => {
      cancelled = true
    }
  }, [open])

  // Persist the session to the browser after each completed turn.
  useEffect(() => {
    if (streaming) return
    if (messages.length) writeChatCache(messages)
  }, [messages, streaming])

  useEffect(() => {
    if (!open) return undefined
    const t = setTimeout(() => textareaRef.current?.focus(), 20)
    const onKeyDown = (e) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        onCloseRef.current?.()
      }
    }
    document.addEventListener('keydown', onKeyDown)
    return () => {
      clearTimeout(t)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [open])

  useEffect(() => {
    const el = transcriptRef.current
    if (el) el.scrollTop = el.scrollHeight
  }, [messages, streaming])

  if (!open) return null

  const entityLabel = contextLabel(context)
  const onComposerKeyDown = (e) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault()
      send()
    }
  }

  return (
    <div className="assistant-overlay animate-fade-in">
      <aside
        ref={dialogRef}
        role="dialog"
        aria-label="Leverage Assistant"
        className="assistant-panel"
      >
        <header className="assistant-panel-header">
          <div className="assistant-panel-heading">
            <span className="assistant-panel-title">
              <img src="/leverage-ai.svg" alt="" aria-hidden="true" className="assistant-panel-title-icon" />
              Leverage Assistant
            </span>
            <span className="assistant-meta-row">
              <span className="assistant-model-chip" title="Fixed backend model — not user-selectable">
                {model || 'space-bunny-free'}
              </span>
              {entityLabel && <span className="assistant-context-chip">Answering about: {entityLabel}</span>}
              {quota && (
                <span
                  className="assistant-model-chip"
                  title={`${quota.total_tokens.toLocaleString('en-IN')} tokens used today · resets at midnight IST`}
                >
                  {quota.remaining === 0
                    ? 'No AI answers left today'
                    : `${quota.remaining} of ${quota.limit} AI answers left today`}
                </span>
              )}
            </span>
          </div>
          <div className="assistant-header-actions">
            <button
              type="button"
              className="assistant-icon-button"
              aria-label="Retrieve the last 10 messages"
              title="Retrieve the last 10 messages"
              onClick={loadHistory}
            >
              <ClockCounterClockwise size={16} />
            </button>
            <button
              type="button"
              className="assistant-icon-button"
              aria-label="Clear chat history"
              title="Clear chat history"
              onClick={clearHistory}
            >
              <Trash size={16} />
            </button>
            <button
              type="button"
              className="assistant-icon-button"
              aria-label="Close assistant"
              onClick={() => onCloseRef.current?.()}
            >
              <X size={16} />
            </button>
          </div>
        </header>

        <div ref={transcriptRef} className="assistant-transcript" aria-live="polite" role="log">
          {retrieving && (
            <div className="assistant-retrieving">
              <Loader size={22} label="Retrieving the old chats…" showLabel />
            </div>
          )}

          {messages.length === 0 && !streaming && !retrieving && (
            <div className="assistant-intro">
              <p className="assistant-intro-text m-0">
                {Array.isArray(context?.entity?.questions) && context.entity.questions.length
                  ? 'Ask about the funds on this page. Answers use only the metrics shown in the comparison.'
                  : 'Ask about funds, categories, or metrics. Every number comes from stored NAV and disclosure data.'}
              </p>
              <div className="assistant-chips" aria-label="Suggested prompts">
                {(Array.isArray(context?.entity?.questions) && context.entity.questions.length
                  ? context.entity.questions
                  : DEFAULT_PROMPTS
                ).map((prompt) => (
                  <button
                    key={prompt}
                    type="button"
                    className="assistant-chip assistant-chip--action"
                    onClick={() => send(prompt)}
                  >
                    {prompt}
                  </button>
                ))}
              </div>
            </div>
          )}

          {messages.map((msg) => {
            if (msg.role === 'user') {
              return (
                <div key={msg.id} className="assistant-msg assistant-msg--user">
                  <div className="assistant-bubble assistant-bubble--user">{msg.text}</div>
                </div>
              )
            }
            return (
              <div key={msg.id} className="assistant-msg assistant-msg--assistant">
                <StreamSteps phases={msg.phases} tools={msg.tools} streaming={msg.streaming} />
                {msg.error ? (
                  <div className="assistant-error-block">
                    <span className="assistant-error-text">
                      <WarningCircle size={13} aria-hidden="true" />
                      {msg.error}
                    </span>
                    <button
                      type="button"
                      className="assistant-chip assistant-chip--action"
                      onClick={retry}
                      disabled={streaming}
                    >
                      <ArrowsClockwise size={12} aria-hidden="true" />
                      Retry
                    </button>
                  </div>
                ) : msg.result ? (
                  <AnswerCard result={msg.result} answerOverride={msg.text} onSuggestion={send} />
                ) : (
                  <div className="assistant-live">
                    {msg.text ? (
                      <StreamingText text={msg.text} />
                    ) : msg.stopped ? (
                      <span className="assistant-stopped">Stopped.</span>
                    ) : null}
                  </div>
                )}
              </div>
            )
          })}
        </div>

        <form
          className="assistant-composer"
          onSubmit={(e) => {
            e.preventDefault()
            if (!streaming) send()
          }}
        >
          <textarea
            ref={textareaRef}
            className="assistant-textarea"
            rows={2}
            value={input}
            maxLength={1000}
            placeholder="Ask anything — e.g. 'Show low-cost large cap funds'"
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={onComposerKeyDown}
            aria-label="Ask the assistant"
          />
          {streaming ? (
            <button type="button" className="assistant-send assistant-send--stop" onClick={stop} aria-label="Stop generating">
              <Square size={13} aria-hidden="true" />
            </button>
          ) : (
            <button type="submit" className="assistant-send" disabled={!input.trim()} aria-label="Send question">
              <PaperPlaneTilt size={15} aria-hidden="true" />
            </button>
          )}
        </form>

        <footer className="assistant-footer">
          <DisclosureNote note="Informational only — not investment advice" />
        </footer>
      </aside>
    </div>
  )
}
