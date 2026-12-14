import { useEffect } from 'react'
import Panel from './Panel'
import { Button } from './Button'
import EmptyState from './EmptyState'
import { trackEvent } from '../../lib/telemetry'

/**
 * ErrorState — the ONE failure surface (UX-018).
 *
 * Almost every page told the user what failed and left them there: no retry, raw server text, and
 * re-submitting was the only (undiscovered) recovery. Every failure now reads the same: a plain
 * reason, an explicit statement that nothing was lost, and one retry.
 */
export default function ErrorState({
  title = 'Something went wrong',
  message,
  reason,
  hint = 'Nothing has been changed. You can try again.',
  onRetry,
  retryLabel = 'Try again',
  retrying = false,
  className = '',
  bare = false,
}) {
  // The reassurance ("nothing has been changed") must survive whichever of `message`/`reason` a
  // caller supplies — it was being dropped whenever a message was given, which is exactly when a
  // user most needs to be told their data is intact.
  const resolvedHint = [message ? reason : null, hint].filter(Boolean).join(' ') || undefined

  const body = (
    <>
      <EmptyState title={title} reason={message || reason} hint={resolvedHint} />
      {onRetry ? (
        <div className="mt-2 flex justify-center">
          <Button
            variant="primary"
            size="md"
            onClick={() => { trackEvent('error.retry'); onRetry() }}
            disabled={retrying}
          >
            {retrying ? 'Trying again…' : retryLabel}
          </Button>
        </div>
      ) : null}
    </>
  )

  // UX-041: a failure is a task event. Counting them is how we learn which surfaces actually break
  // for people, rather than which ones we happened to fix.
  useEffect(() => { trackEvent(`error.shown:${title}`) }, [title])
  // `bare` for callers already inside a Panel; otherwise the shared wrapper.
  if (bare) {
    return (
      <div role="alert" className={className}>{body}</div>
    )
  }
  return (
    <Panel className={className}>
      <div role="alert">{body}</div>
    </Panel>
  )
}
