import { Metric } from '../../components/ui/Metric'

// Thin alias kept so the ~17 analytics sections that import `AnalyticsMetric`
// do not need a rename (CP-04 consolidated the implementation into
// `components/ui/Metric` so the analytics surface and the rest of the app can
// never drift apart again — U-10 found this component's fallback size
// disagreeing with the type-scale token).
//
// `hero` = the page's ONE decisive number; `MetricGrid` (same module) lays out
// a responsive metric row.
export default Metric
