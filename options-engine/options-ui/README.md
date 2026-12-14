# LEVERAGE Options UI (static preview)

Next version of the Options section. Synthetic data only: no backend, no database. `../frontend/` is untouched.

```bash
npm install
npm run dev      # http://localhost:5180 via .claude/launch.json, or Vite's default port
npm run build
```

## Pages (linkable by URL hash)
| Page | Sub-views |
|---|---|
| `#/today` | Market read, price chart, model call, key levels, signal history |
| `#/chain` | Chain, Best strikes, Time decay, OI & Volume heatmap, Screener |
| `#/insights` | OI Walls & Heatmap, Money Flow, Big Money Levels, Volatility |
| `#/strategies` | Builder, Strategy Finder, Straddle & Strangle, My Drafts |
| `#/paper` | Positions & Orders, Performance, Auto-Trade |

The right tool strip docks the full TradingView-style Option Chain (all sub-views) or the Calendar beside the page (slides over on small screens).

## One-screen rule
At 1024px and wider the workspace is exactly the space between the site chrome and the P&L bar (`.ov-screen`).
Pages never scroll the window: use `ov-page` for a page, `ov-pane` for a part that may scroll inside itself,
and move secondary content behind inner tabs, popovers or sheets.

## Mounting on the main site
- Mount `<OptionsProvider><OptionsWorkspace/></OptionsProvider>` in the page's main column.
- Wire the site's rail buttons to `setSheet("chain" | "calendar")` and render `<RailSheet/>` once.
- `src/preview-shell/` only imitates the main site for this preview. Do not port it.

## Where things live
| Path | What |
|---|---|
| `src/options/pages/<page>/` | One folder per page |
| `src/options/shared/` | Rules used by more than one page: auto-trade, levels, expiry, order checks |
| `src/components/tv/` | Pill tabs, dropdowns, data table, ECharts wrapper, layout pieces |
| `src/components/ui/` | shadcn/ui components |
| `src/data/mock.ts` | Synthetic market data |

## Libraries
shadcn/ui (Radix) and Lucide, Apache ECharts, TradingView Lightweight Charts, TanStack Table, Tailwind v4.

## Before connecting real data
- All numbers are generated; margin, price history and IV rank are illustrative.
- Paper orders and settings live in memory and reset on reload.
- The page chunk with ECharts is large (about 225 kB gzipped).
