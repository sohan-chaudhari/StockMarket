/**
 * Query caching and retry policy, in one place.
 *
 * Why a module rather than inline options
 * ---------------------------------------
 * `staleTime` was already set on ~18 queries, each with its own number and its own comment. They
 * had drifted: 2, 5 and 10 minutes for data that all refreshes on the same nightly schedule. A
 * policy spread across eighteen call sites is not a policy — it is eighteen decisions that happen
 * to look similar.
 *
 * The tiers below are tied to **how often the underlying data actually changes**, which is the only
 * thing `staleTime` should be derived from.
 */

/** How often the backend recomputes each class of data. */
export const REFRESH = {
  /** Rebuilt by the nightly pipeline (22:00 IST). Does not change during a working day. */
  nightly: 24 * 60 * 60 * 1000,
  /** Derived from the nightly metrics but cheap to recompute on read. */
  hourly: 60 * 60 * 1000,
  /** Changes when the user changes it — profile, goals, holdings. */
  userData: 2 * 60 * 1000,
  /** Live-ish: alerts and drift, which a background job can update at any time. */
  volatile: 30 * 1000,
}

/**
 * The `staleTime` to use for each class.
 *
 * Deliberately **not** `Infinity` for nightly data, even though the data genuinely does not change
 * within a day. A tab left open across the nightly rebuild would then never see the new numbers —
 * and `refetchOnWindowFocus` is off, so nothing else would prompt a refetch. The cost of a
 * conservative value is one request per hour; the cost of `Infinity` is a stale dashboard that
 * looks live.
 */
export const STALE = {
  nightly: 60 * 60 * 1000,     // 1 hour — one refetch per hour for data that changes once a day
  hourly: 15 * 60 * 1000,
  userData: 2 * 60 * 1000,
  volatile: 30 * 1000,
}

/**
 * How long an unused cache entry is kept.
 *
 * Longer than the longest `staleTime` on purpose: the point of `gcTime` is that navigating away and
 * back is instant, and an entry that is garbage-collected before it goes stale was never cached at
 * all.
 */
export const GC_TIME = 60 * 60 * 1000

/**
 * Whether a failed query should be retried.
 *
 * **A 4xx is never retried.** It is a deterministic answer: a malformed request, a missing object,
 * or a token the server has already rejected. Retrying it does not change the outcome, it triples
 * the latency of a guaranteed failure, and it multiplies the load a broken client puts on the API —
 * which is exactly the traffic a rate limiter then has to absorb.
 *
 * A 5xx or a network error is worth one more try: those are the failures that are frequently
 * transient.
 */
export function shouldRetry(failureCount, error) {
  const status = error?.response?.status

  // 401 is handled by the axios interceptor, which refreshes once and retries the original
  // request. Retrying here as well would race that, and a second 401 means the refresh failed —
  // in which case retrying is pointless by definition.
  if (status === 401) return false

  // Any other client error: deterministic, so retrying is pure cost.
  if (status >= 400 && status < 500) return false

  // Two retries after the first attempt: three requests total. Bounded, because an unbounded
  // retry against a genuinely down service is a denial of service with extra steps.
  return failureCount < 2
}

/**
 * Exponential backoff with jitter, capped.
 *
 * Jitter is not decoration. Without it, every client that failed during the same blip retries in
 * lockstep and re-creates the load spike that caused the blip — the thundering herd, aimed at your
 * own API.
 */
export function retryDelay(attemptIndex) {
  const base = Math.min(1000 * 2 ** attemptIndex, 8000)
  return base * (0.5 + Math.random() * 0.5)
}

/** The options every query should start from. */
export const QUERY_DEFAULTS = {
  staleTime: STALE.nightly,
  gcTime: GC_TIME,
  retry: shouldRetry,
  retryDelay,
  refetchOnWindowFocus: false,
}
