/** The weekly NIFTY expiry a trade opened on `day` (UTC midnight) uses: the next Tuesday after it, never the same day. */
export function weeklyExpiry(day: number) {
  const days = (2 - new Date(day).getUTCDay() + 7) % 7 || 7
  const label = new Date(day + days * 86_400_000).toLocaleDateString("en-US", { month: "short", timeZone: "UTC" })
  return { label: `${new Date(day + days * 86_400_000).getUTCDate()} ${label}`, days }
}
