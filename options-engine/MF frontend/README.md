# Mutual Fund frontend — read-only design reference

This folder is a **vendored, read-only copy of the Mutual Fund frontend** (`frontend_MF`).
It is committed to this repository so that the Options Intelligence UI upgrade always has the
reference design system available, on any machine, without depending on a path outside the repo.

## Rules

- **Never modify anything under `MF frontend/`.** It is evidence, not product code.
- **Never import from it.** Options Intelligence must not gain `@headlessui/react`,
  `@phosphor-icons/react`, `@tanstack/react-query`, `axios` or `oxlint` because they appear here.
  Primitives are **adapted** to the Options stack (React 18 / Vite 5 / Tailwind 3.3 / lucide-react /
  zustand), never copied verbatim.
- Framework skew is deliberate and must be respected:

  | | Mutual Fund (reference) | Options (target) |
  |---|---|---|
  | React | 19 | 18 |
  | Vite | 8 | 5 |
  | Router | 7 | 7 |
  | Icons | `@phosphor-icons/react` | `lucide-react` |
  | Menus/dialogs | `@headlessui/react` + own `Dialog` | own primitives |
  | State/data | TanStack Query + axios | zustand + fetch |

## Where to look

| What | Path |
|---|---|
| The design system (tokens, component classes, motion, focus, page families) | `frontend/src/index.css` (798 lines) |
| Token mirror for charts + semantic helpers | `frontend/src/lib/theme.js` |
| WCAG maths + guards | `frontend/src/lib/contrast.js`, `src/lib/contrast.test.js` |
| INR / % / Indian-grouping / compact formatters | `frontend/src/lib/format.js` |
| UI primitives (`Panel`, `Button`, `Badge`, `PageHeader`, `KpiCard`, `MetricCard`, `EmptyState`, `ErrorState`, `Skeleton`, `PageSkeleton`, `Dialog`, `Loader`) | `frontend/src/components/ui/` |
| Metric layout primitives (`MetricGrid`, `MetricValue`, `ScoreBar`, `DataUnavailable`) | `frontend/src/components/` |
| App shell: sticky nav, grouped menus, mobile drawer, command palette, page families | `frontend/src/components/Layout.jsx` |
| Tables | `frontend/src/components/portfolio/HoldingsTable.jsx`, `recommend/RecommendedFundsTable.jsx`, `.matrix-table` in `index.css` |
| Design-system guards to adapt | `frontend/src/test/{designTokens,cssCascade,deadCss,scalesAndLayers,layoutShell,layoutScroll,loadingTreatment,modalsUseDialog}.test.*`, `src/components/ui/{a11y,axe}.test.jsx` |
| Page header / page skeleton patterns | `frontend/src/components/ui/{PageHeader,PageSkeleton,RouteFallback}.jsx` |

## Provenance

- Source: the user-supplied `frontend_MF` reference (Mutual Fund product), vendored
  `2026-10-29`.
- `node_modules/`, `dist/` and `.env` are git-ignored (see the nested `.gitignore`
  plus the repository root `.gitignore`), so this copy stays small and contains no build output
  and no local secrets.
- Consumed by the Options UI upgrade plan:
  `docs/Fronted/OPTIONS_INTELLIGENCE_UI_IMPLEMENTATION.md` (§7 reference, §8 mappings)
  and `docs/Fronted/PROGRESS_AND_HANDOFF.md`.
