/** Plain-word result of a call. */
import type { Signal } from "./data"

export function outcomeText(s: Signal) {
  switch (s.outcome) {
    case "open":
      return "Still open"
    case "target":
      return `Target ${s.targetsHit} hit`
    case "stop":
      return "Stop-loss hit"
    case "time":
      return "Closed at 3:00 PM"
    case "logged":
      return "Result not tracked"
    default:
      return "No trade"
  }
}
