import { Component } from 'react'

const PANEL = {
  maxWidth: '520px',
  margin: '0 auto',
  padding: '1.5rem',
  background: 'var(--color-bg-primary)',
  border: '1px solid var(--color-border)',
  borderRadius: '12px',
}

const CODE = {
  fontSize: '0.7rem',
  fontFamily: 'var(--font-mono)',
  color: 'var(--text-muted)',
  background: 'rgba(255,255,255,0.03)',
  border: '1px solid var(--color-border)',
  borderRadius: '6px',
  padding: '0.75rem',
  overflowX: 'auto',
  whiteSpace: 'pre-wrap',
  wordBreak: 'break-word',
  marginTop: '1rem',
}

export default class ErrorBoundary extends Component {
  constructor(props) {
    super(props)
    this.state = { error: null }
    this.handleReset = this.handleReset.bind(this)
  }

  static getDerivedStateFromError(error) {
    return { error }
  }

  componentDidCatch(error, info) {
    if (import.meta.env.DEV) {
      console.error('ErrorBoundary caught an error:', error, info)
    }
  }

  handleReset() {
    this.setState({ error: null })
  }

  render() {
    const { error } = this.state
    const { children, fallback } = this.props

    if (!error) return children
    if (typeof fallback === 'function') return fallback(error, this.handleReset)

    // ── Never show a stack trace to a user ──────────────────────────────────
    // The previous version rendered `error.stack` unconditionally. In production that leaks file
    // paths, library versions and internal structure — a free map of the codebase — and it is
    // useless to the person reading it. A short reference they can quote to support is more
    // useful to them and reveals nothing.
    //
    // The correlation id comes from the API response when there is one (`X-Request-ID` is set on
    // every backend response), so the same string appears in the server logs.
    const isDev = Boolean(import.meta.env.DEV)
    const requestId = error?.response?.headers?.['x-request-id'] || error?.requestId || null
    const reference = requestId || Math.random().toString(36).slice(2, 10)

    return (
      <div
        role="alert"
        style={{ minHeight: '100vh', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '1.5rem' }}
      >
        <div style={PANEL}>
          <div
            style={{
              fontSize: '0.65rem',
              fontWeight: 700,
              letterSpacing: '0.08em',
              textTransform: 'uppercase',
              color: 'var(--signal-bearish)',
              marginBottom: '0.5rem',
            }}
          >
            Something went wrong
          </div>
          <h1 style={{ fontSize: '1.1rem', fontWeight: 700, color: 'var(--color-text-primary)', margin: 0 }}>
            This view crashed while rendering.
          </h1>
          <p style={{ fontSize: '0.8rem', color: 'var(--color-text-secondary)', margin: '0.5rem 0 0' }}>
            The error was caught before it could break the rest of the app. Reload to try again.
          </p>

          <p style={{ fontSize: '0.75rem', color: 'var(--text-muted)', margin: '0.75rem 0 0' }}>
            Reference: <code style={{ fontFamily: 'var(--font-mono)' }}>{reference}</code>
          </p>

          {/* The detail is DEV-only. In production the reference above is the whole message. */}
          {isDev && <pre style={CODE}>{error?.stack || error?.message || String(error)}</pre>}

          <div style={{ display: 'flex', gap: '0.75rem', marginTop: '1.25rem' }}>
            <button
              type="button"
              onClick={() => window.location.reload()}
              style={{
                background: 'var(--color-accent)',
                color: '#05070D',
                fontSize: '0.825rem',
                fontWeight: 600,
                padding: '0.5rem 1.25rem',
                borderRadius: '8px',
                border: 'none',
                cursor: 'pointer',
              }}
            >
              Reload page
            </button>
            <button
              type="button"
              onClick={this.handleReset}
              style={{
                background: 'rgba(255,255,255,0.04)',
                border: '1px solid var(--color-border)',
                color: 'var(--color-text-secondary)',
                fontSize: '0.825rem',
                fontWeight: 500,
                padding: '0.5rem 1.25rem',
                borderRadius: '8px',
                cursor: 'pointer',
              }}
            >
              Try again
            </button>
          </div>
        </div>
      </div>
    )
  }
}
