# Options redesign: API and screen audit (plan only, no UI code changed)

Map and wireframes: `options-redesign.excalidraw` (open at excalidraw.com → Open).

Verdicts: **KEEP** = shown, **MERGE** = shown once inside another block, **PRO** = kept but collapsed, **DROP** = removed from UI (backend untouched).

## 1. Pages

| Page | Question it answers | First thing seen | Then | On demand |
|---|---|---|---|---|
| Today | What should I do now? | Market read line + Model call | Structure chart with levels | Key levels ruler, signal history |
| Option Chain | Which strike? | Prices & OI table | Greeks / Decay views | Screener filters, liquidity, columns |
| Insights | Where is the market leaning? | One-sentence answer per tab | One main chart + 4 numbers | Pro Greeks, vol smile |
| Strategy | How do I trade my view? | Pick a view | Ranked suggestions, legs, payoff | Greeks, shift/width/hedge, saved |
| Paper Trading | How am I doing? | Balance, P&L, auto-trade status | Positions and orders | Performance, auto-trade settings |

## 2. Every screen block today → verdict

| Block today | What it shows | Verdict | New home | Why |
|---|---|---|---|---|
| Model State panel | Call/put, strike, premium, entry, SL, targets, invalidation, pillar scores, tier | KEEP | Today (right panel) | This is the product. Pillars become plain-word bars; SNIPE/Observation wording simplified |
| Structure chart (SMC) | 5m index chart, FVG/order blocks, call/put walls, liquidity pockets, entry/SL/TP | KEEP | Today (centre) | The visual proof of the call; add a Layers toggle so it is not all on at once |
| Day's range + institutional conviction | Low-high bar, conviction level | MERGE | Today chart header | Two small facts, not a block |
| OI Microstructure panel | Walls, support/resist, swing high/low, build-up, pressure, migration | MERGE | Today key levels; Insights › Money flow | Levels repeat elsewhere |
| EIFE panel | Flow score, confidence, GEX/OI strike ladder, z-scores, trade structure | MERGE | Insights › Levels | Same engine as the Dealer Positioning page; z-scores go under 'Why' |
| Convexity Alignment Matrix | Strike, delta, coherence, class, rank | MERGE | Option Chain 'suggested' marks | It answers 'which strike' |
| Time Decay Intelligence | Premium now vs projected at expiry, decay % | KEEP | Option Chain › Decay view | Useful for expiry day; plain column names |
| Opportunity Map | Volume bars + delta line for 30 strikes | DROP | — | Volume and delta are chain columns |
| Coherence strip | ADX 15m/5m, exhaustion, VIX | MERGE | VIX in context line; ADX/exhaustion in 'Why this call' | Only matters as a reason |
| PCR strip | PCR skew, put/call OI, weighted PCR, concentration | MERGE | Chain footer; Money flow | Shown again in 3 places |
| Flow strip | FII, DII, options OI lean, futures lean | MERGE | Insights › Money flow (FII/DII) | Daily data, not a live strip |
| Market ticker strip | Brent, Dow, Nasdaq, S&P, NIFTY futures | DROP | Main-site ticker | Main site already has a ticker tape |
| Market closed notice | Closed message | MERGE | Live/closed dot in context line |  |
| Options header (symbol, delete account, redeem code) | Account menu | MERGE | Main-site profile menu; symbol in context line | Global header already exists |
| Archive page | Past signals: time, strike, side, premium, score, ADX, PCR | KEEP | Today › Signal history |  |
| Analytics top bar, command palette, shortcuts, breadcrumbs | Second and third navigation layers | DROP | One 5-item sub-nav | Four navigation levels today |
| Analytics context bar | ATM IV, IV percentile, expiry | KEEP | Context line on all pages |  |
| 3 narrative banners (market, flow, volatility) | Headline, why, watch, invalidated if | KEEP | Top line of Today and each Insights tab | Best retail-friendly text you have |
| Key Levels | Walls, gamma flip, max pain, pin, spot | KEEP | Today ruler (the one home for levels) |  |
| Dealer Positioning | IFS, confidence, regime, net GEX/delta/gamma/theta/vega | KEEP | Insights › Levels | Greek totals under Pro |
| Gamma exposure | GEX by strike, flip, walls | KEEP | Insights › Levels main chart |  |
| Delta / Vanna / Charm exposure | Net/call/put exposure, heatmaps, strike tables | PRO | Insights › Levels › Pro toggle | One chart with a Greek switch, not 3 pages |
| Flow | PCR, walls, ATM IV, skew, concentration | KEEP | Insights › Money flow |  |
| OI Heatmap | OI by strike, walls, OI change | MERGE | Insights › Money flow |  |
| Intraday charts | PCR, IV, build-up over time | KEEP | PCR/build-up → Money flow; IV → Volatility |  |
| FII / DII | Futures/options/stock positions, cash net, history | KEEP | Insights › Money flow |  |
| Futures OI | Futures OI and price over time | KEEP | Insights › Money flow |  |
| Multi-Strike OI | Pick strikes, OI over time, replay | MERGE | Money flow 'OI over time' (click a strike) | Replay scrubber dropped |
| IV Analytics | IV rank, percentile, min/max, skew | KEEP | Insights › Volatility |  |
| Vol Surface | Smile and term structure | PRO | Volatility › Pro |  |
| Expected Move | 1/2/3 SD ranges, straddle | KEEP | Insights › Volatility; 1SD in read line |  |
| Liquidity map | Spread, tiers per strike | MERGE | Dot per strike in chain | Matters when choosing a strike |
| Option Chain | LTP, OI, Greeks, expiry, open in builder | KEEP | Option Chain |  |
| Options Screener | Filters, presets, results table | MERGE | Filter drawer on the chain | Same rows as the chain |
| Technical Signals | MA 20/50/200, candle patterns, crossovers | DROP (confirm) | Main-site chart workspace | Generic charting, not options |
| Strategy Builder | Legs, payoff, POP, Greeks, margin, shift/width/hedge | KEEP | Strategy › Build |  |
| Strategy Wizard | View → ranked strategies | KEEP | Strategy step 1 | Becomes the entrance to the builder |
| Multi Straddle/Strangle | Combined premium over time | MERGE | Volatility › straddle premium |  |
| My Drafts | Saved strategies | MERGE | Strategy › Saved tab |  |
| Watchlist | Own options watchlists | DROP (confirm) | Main-site Watchlist panel | Duplicate, if the main one can hold option contracts |
| Expiry Calendar | Expiries and NSE holidays | MERGE | Expiry dropdown (with days left, holidays) |  |
| Paper Trading panel | Balance, P&L, order form, positions, settings (about 30 fields) | KEEP, split | Paper Trading page, 3 tabs | Heaviest block on the current home page |
| Order book + trace | Pending/open/closed, modify, cancel, signal→exit trace | KEEP | Positions & orders |  |
| History + trends | Win rate, profit factor, Sharpe, exits, CSV | KEEP | Performance |  |
| Exec status + Signal diagnostic | Why auto-trade is or is not firing | MERGE | Auto-trade tab checklist; 1 line on Today | Two panels answer the same question |
| Portfolio Greeks (inside builder) | Greeks of open positions | MERGE | Positions & orders | Belongs with positions |

## 3. All 97 backend routes

### Live signal and market data (17)

| Route | Returns | Shown today | New place | Verdict |
|---|---|---|---|---|
| `GET /api/signals` | Model call, pillars, SMC zones | Model State, chart, strips | Today | KEEP |
| `GET /api/price_stream` | Live price, candles, premiums, order closes (SSE) | Everything live | All pages | KEEP |
| `GET /api/status` | Spot, ADX, VIX, PCR, FII/DII, day story, decay table | Strips, chart footer, decay table | Context line, Today, Decay | KEEP |
| `GET /api/full_index_history` | Index candles | Structure chart | Today | KEEP |
| `GET /api/option_chain` | Raw live chain | Matrix, opportunity map, EIFE ladder | Chain (one source with chain-analytics) | MERGE |
| `GET /api/instruments` | Expiries and strikes | Expiry, convexity matrix | Context line, Chain | KEEP |
| `GET /api/oi_microstructure` | Walls, pressure, migration | OI Microstructure panel | Today levels, Money flow | MERGE |
| `GET /api/eife` | Institutional flow composite | EIFE panel | Same data as dealer-positioning | MERGE |
| `GET /api/global_markets` | US indices, Brent | Ticker strip | Main-site ticker | DROP |
| `GET /api/signal_archive` | Past signals | Archive | Today › history | KEEP |
| `POST /api/focus_token` | Prioritise ticks for a strike | On option select | Same, invisible | KEEP |
| `GET /api/alpha_metrics` | Signal metrics | Fetched every 3 s, never displayed | Stop fetching | DROP |
| `GET /api/history` | Signal history | No screen calls it | — | not UI |
| `GET /api/fii_data` | FII data | No screen calls it (arrives in /status) | — | not UI |
| `GET /api/price_consistency` | Price cross-check | No screen | — | not UI |
| `GET /api/polling_status` | Poller state | No screen | — | not UI |
| `GET /api/ping` | Liveness | No screen | — | not UI |

### Analytics (37)

| Route | Returns | Shown today | New place | Verdict |
|---|---|---|---|---|
| `GET /api/analytics/gex/<s>` | Gamma exposure by strike, flip, max pain | Gamma, Key Levels, banner | Today ruler, Levels | KEEP |
| `GET /api/analytics/gex/<s>/history` | GEX over time | No screen | — | not UI |
| `GET /api/analytics/dex/<s>` | Delta exposure | Delta page, Positioning | Levels › Pro | PRO |
| `GET /api/analytics/vex/<s>` | Vanna exposure | Vanna page | Levels › Pro | PRO |
| `GET /api/analytics/charm/<s>` | Charm exposure | Charm page | Levels › Pro | PRO |
| `GET /api/analytics/theta-vega/<s>` | Net theta/vega | Positioning | Levels › Pro | PRO |
| `GET /api/analytics/vex-dex/<s>/history` | History | No screen | — | not UI |
| `GET /api/analytics/flow/<s>` | PCR, walls, IV skew | Flow, Key Levels | Money flow | KEEP |
| `GET /api/analytics/flow/<s>/history` | PCR/IV/build-up over time | EIFE, IV, Intraday | Money flow, Volatility | KEEP |
| `GET /api/analytics/dealer-positioning/<s>` | Flow score, confidence, regime | Positioning, banner | Levels, Today read line | KEEP |
| `GET /api/analytics/expected-move/<s>` | SD ranges | Expected Move | Volatility, read line | KEEP |
| `GET /api/analytics/liquidity/<s>` | Spread per strike | Liquidity map | Chain dot | MERGE |
| `GET /api/analytics/iv-rank/<s>` | IV rank/percentile | Context bar, IV | Context line, Volatility | KEEP |
| `GET /api/analytics/fii-dii` | FII/DII positions | FII/DII tab | Money flow | KEEP |
| `GET /api/analytics/vol-surface/<s>` | Smile, term structure | Vol Surface | Volatility › Pro | PRO |
| `GET /api/analytics/strategy-templates` | Templates | Builder | Strategy | KEEP |
| `POST /api/analytics/strategy-builder/preview` | Payoff, POP, Greeks | Builder | Strategy | KEEP |
| `GET /api/analytics/strategy-wizard/<s>` | Ranked suggestions | Wizard | Strategy step 1 | KEEP |
| `POST /api/analytics/strategies` | Save | Builder | Strategy | KEEP |
| `GET /api/analytics/strategies` | List saved | Drafts | Strategy › Saved | KEEP |
| `DELETE /api/analytics/strategies/<id>` | Delete saved | Drafts | Strategy › Saved | KEEP |
| `GET /api/analytics/oi-heatmap/<s>` | OI by strike | Heatmap, levels | Money flow | MERGE |
| `GET /api/analytics/spot/<s>` | Spot only | Shared spot poller | Context line | KEEP |
| `GET /api/analytics/chain-analytics/<s>` | Chain with Greeks, PCR, build-up | Chain, builder | Chain, Strategy | KEEP |
| `GET /api/analytics/screener/<s>` | Filtered strikes | Screener | Chain filter drawer | MERGE |
| `GET /api/analytics/multi-strike-oi/<s>` | OI history for strikes | Multi-strike, straddle | Money flow | MERGE |
| `GET /api/analytics/expiry-calendar` | Expiries, holidays | Calendar, context bar | Expiry dropdown | MERGE |
| `GET /api/analytics/multi-straddle/<s>` | CE+PE premium history | Straddle page | Volatility | MERGE |
| `GET /api/analytics/futures-oi/<s>` | Futures OI history | Futures OI | Money flow | KEEP |
| `GET /api/analytics/technical-signals/<s>` | MA, candle patterns | Technical Signals | Main-site chart (confirm) | DROP |
| `GET /api/analytics/watchlists` | List | Watchlist | Main-site watchlist (confirm) | DROP |
| `POST /api/analytics/watchlists` | Create | Watchlist | 〃 | DROP |
| `DELETE /api/analytics/watchlists/<id>` | Delete | Watchlist | 〃 | DROP |
| `POST /api/analytics/watchlists/<id>/items` | Add item | Watchlist | 〃 | DROP |
| `DELETE /api/analytics/watchlist-items/<id>` | Remove item | Watchlist | 〃 | DROP |
| `GET /api/analytics/portfolio-greeks` | Greeks of open positions | Builder | Paper › Positions | MERGE |
| `POST /api/analytics/drafts/import-positions/<s>` | Positions → draft | No screen | — | not UI |

### Paper trading (21)

| Route | Returns | Shown today | New place | Verdict |
|---|---|---|---|---|
| `GET /api/paper/account` | Balance, unrealised | Panel | Paper top row | KEEP |
| `GET /api/paper/positions` | Open positions | Panel | Positions | KEEP |
| `POST /api/paper/open` | Market paper order | Order form | One order dialog (market) | MERGE |
| `POST /api/paper/orders/manual` | Limit paper order | Order form | One order dialog (limit) | MERGE |
| `POST /api/paper/close/<id>` | Close position | Panel, order book | Positions | KEEP |
| `GET /api/paper/history` | Closed trades | History | Performance | KEEP |
| `GET /api/paper/config` | Auto settings | Settings | Auto-trade | KEEP |
| `PUT /api/paper/config` | Save settings | Settings | Auto-trade | KEEP |
| `GET /api/paper/exec-status` | Why blocked | Exec status | Auto-trade checklist, Today line | MERGE |
| `GET /api/paper/signal-diagnostic` | Gate-by-gate | Diagnostic | Auto-trade checklist | MERGE |
| `GET /api/paper/orders` | All orders | Order book | Positions & orders | KEEP |
| `PUT /api/paper/orders/<id>` | Modify SL/TP/limit | Order book | Positions & orders | KEEP |
| `GET /api/paper/orders/<id>/trace` | Order lifecycle | Order book | Trace drawer | KEEP |
| `DELETE /api/paper/orders/<id>` | Cancel | Order book | Positions & orders | KEEP |
| `GET /api/paper/chain/<s>` | Chain for order form | Order form | Order dialog | KEEP |
| `POST /api/paper/reset-peak-balance` | Reset drawdown | Exec status | Auto-trade | KEEP |
| `GET /api/paper/export` | CSV | History | Performance | KEEP |
| `GET /api/paper/stats` | Win rate, PF, Sharpe | History | Performance | KEEP |
| `GET /api/paper/trends` | P&L by period | History | Performance | KEEP |
| `GET /api/paper/analytics/entry-delay` | Alpha decay diagnostic | No screen | Developer only | not UI |
| `GET /api/paper/analytics/exit-quality` | Exit diagnostic | No screen | Developer only | not UI |

### Account and operations (22)

| Route | Returns | Shown today | New place | Verdict |
|---|---|---|---|---|
| `POST /api/auth/signup` | Account | Auth pages | Main-site auth | MERGE |
| `POST /api/auth/login` | Account | Auth pages | Main-site auth | MERGE |
| `POST /api/auth/refresh` | Account | Auth pages | Main-site auth | MERGE |
| `POST /api/auth/logout` | Account | Auth pages | Main-site auth | MERGE |
| `POST /api/auth/delete-account` | Account | Auth pages | Main-site auth | MERGE |
| `POST /api/auth/verify-email` | Account | Auth pages | Main-site auth | MERGE |
| `POST /api/auth/resend-verification` | Account | Auth pages | Main-site auth | MERGE |
| `POST /api/auth/forgot-password` | Account | Auth pages | Main-site auth | MERGE |
| `POST /api/auth/verify-reset-otp` | Account | Auth pages | Main-site auth | MERGE |
| `POST /api/auth/reset-password` | Account | Auth pages | Main-site auth | MERGE |
| `GET /api/auth/me` | Profile | App | Main-site auth | MERGE |
| `POST /api/auth/redeem-code` | Beta access | Header menu | Locked state on Paper Trading | KEEP |
| `POST /api/admin/generate-code` | Admin | No screen | — | not UI |
| `GET /api/health` | Operations / debug | No screen | — | not UI |
| `GET /api/ready` | Operations / debug | No screen | — | not UI |
| `GET /api/metrics` | Operations / debug | No screen | — | not UI |
| `GET /debug/sse-delay-test` | Operations / debug | No screen | — | not UI |
| `POST /api/debug/inject_tick` | Operations / debug | No screen | — | not UI |
| `GET /api/debug/inspect_cache` | Operations / debug | No screen | — | not UI |
| `POST /api/debug/reset_cache` | Operations / debug | No screen | — | not UI |
| `GET /api/debug/list_routes` | Operations / debug | No screen | — | not UI |
| `GET /debug/test` | Operations / debug | No screen | — | not UI |

## 4. How it gets built (after approval)

- Reuse `options-ui`: rulebook tokens, shadcn/ui, TradingView Lightweight Charts, preview shell. Keep the chain and payoff work.
- Replace the single 4-tab page with the 5 pages; static data shaped like the real API responses, so wiring later is a swap.
- Order: shell + context line → Today → Option Chain → Paper Trading → Strategy → Insights.
- Every block gets loading, empty, stale and market-closed states.

## 5. Assumptions to confirm

- Main-site Watchlist can hold option contracts, and its chart page covers MA/candle patterns.
- Main-site right panel (Watchlist, Top Movers) collapses to the icon rail on Options pages so Today has room.
- BANKNIFTY/FINNIFTY show analytics only; paper trading stays NIFTY.
