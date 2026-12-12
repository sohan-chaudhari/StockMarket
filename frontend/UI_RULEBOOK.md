# LEVERAGE — Master UI Rule Book & Design System Specification

> **Status:** Approved Design Standard (Single Source of Truth)  
> **Target Directory:** `StockMarket/fronted/` *(isolated from legacy `StockMarket/StockMarket/frontend/`)*  
> **Tech Stack:** HTML5, CSS3, Vanilla JavaScript (Zero build step, FastAPI `StaticFiles` & static-host compatible)  
> **Design Reference:** [ui.shadcn.com](https://ui.shadcn.com/docs) (Dark Neutral Theme + `shadcn/typeset`) · **Icons:** [Lucide Icons](https://lucide.dev) (Inline SVG) · **Charts:** TradingView Lightweight Charts + Treemap Heatmap

---

## 1. Core Principles (For All 3 Co-Founders)

Every page across **LEVERAGE** — Core Dashboard, Stocks & Overview, Options Analytics & Option Chain, Mutual Fund Intelligence, Stock Recommendations, Portfolio Intelligence, Screener, News, and Auth — **must** follow this Rule Book so all 3 workstreams merge into one cohesive institutional-grade FinTech product.

1. **Zero Hardcoded Colors or Fonts:** Always reference CSS custom properties (`var(--*)`) from `tokens.css`. Never hardcode hex values in page-level CSS or inline styles.
2. **One Icon System Only:** Use **Lucide SVG icons** exclusively (uniform `1.75px` stroke, `currentColor`). Never mix FontAwesome, emojis, or arbitrary icon packs in UI chrome.
3. **Tabular Numbers Everywhere:** Every price, P&L, percentage, volume, strike, NAV, and ratio **must** use `font-family: var(--font-mono)` with `font-variant-numeric: tabular-nums` so live ticks never shift layout.
4. **Pure HTML/CSS/JS Translation of `shadcn/ui`:** We adopt `shadcn/ui`'s exact visual tokens, component anatomy, and accessibility states using reusable `.ui-*` CSS classes and lightweight Vanilla JS helpers—no React, Tailwind CLI, or Node build pipeline required.
5. **Isolated Workspace:** All new frontend files live inside `StockMarket/fronted/`. Never overwrite or mix with `StockMarket/StockMarket/frontend/`.

---

## 2. Color System & Design Tokens (`tokens.css`)

Preserves the existing LEVERAGE pure-black canvas (`#000000`) combined with `shadcn/ui` dark neutral borders and your chosen brand & market palette.

```css
:root {
  /* === Surfaces (Deep Black & Dark Neutral) === */
  --bg-canvas: #000000;
  --bg-card: #141416;
  --bg-card-glass: rgba(20, 20, 22, 0.72);
  --bg-elevated: #1E1E21;
  --bg-muted: #18181B;
  --bg-popover: #141416;

  /* === Borders & Dividers === */
  --border-default: #27272A;
  --border-strong: #333333;
  --border-focus: #0077B6;

  /* === Typography Colors === */
  --text-primary: #FFFFFF;
  --text-secondary: #A1A1AA;
  --text-muted: #83838D;       /* WCAG AA compliant on #000000 */
  --text-inverse: #000000;

  /* === Brand Blue (Primary Interactive Accent) === */
  --brand-primary: #0077B6;    /* Primary buttons, active borders, focus rings */
  --brand-hover: #023E8A;      /* Hover / pressed / deep accent fill */
  --brand-highlight: #0096C7;  /* Subtle link / active focus glow */
  --brand-soft: rgba(0, 119, 182, 0.14);

  /* === Market Movement Colors === */
  --market-green: #26A69A;
  --market-green-soft: rgba(38, 166, 154, 0.14);
  --market-green-border: rgba(38, 166, 154, 0.35);

  --market-red: #F23645;
  --market-red-soft: rgba(242, 54, 69, 0.14);
  --market-red-border: rgba(242, 54, 69, 0.35);

  /* === Semantic Status Colors === */
  --status-warning: #F59E0B;
  --status-warning-soft: rgba(245, 158, 11, 0.14);
  --status-info: #38BDF8;
  --status-info-soft: rgba(56, 189, 248, 0.14);

  /* === Overlays & Light Blur (Auth / Modals) === */
  --backdrop-light-blur: rgba(10, 10, 11, 0.55);
  --backdrop-blur-px: 4px;     /* Subtle blur so dashboard remains faintly visible */

  /* === Typography === */
  --font-heading: 'Inter', -apple-system, BlinkMacSystemFont, sans-serif;
  --font-body: 'Montserrat', -apple-system, BlinkMacSystemFont, sans-serif;
  --font-mono: 'Geist', 'JetBrains Mono', monospace;

  /* === Spacing Scale (4px Base) === */
  --space-1: 4px;
  --space-2: 8px;
  --space-3: 12px;
  --space-4: 16px;
  --space-5: 24px;
  --space-6: 32px;
  --space-7: 48px;

  /* === Border Radius === */
  --radius-sm: 6px;
  --radius-md: 10px;
  --radius-lg: 14px;
  --radius-pill: 9999px;

  /* === Elevation / Shadows === */
  --shadow-sm: 0 2px 8px rgba(0, 0, 0, 0.35);
  --shadow-md: 0 8px 24px rgba(0, 0, 0, 0.45);
  --shadow-lg: 0 16px 48px rgba(0, 0, 0, 0.60);

  /* === Z-Index Layering === */
  --z-base: 1;
  --z-header: 40;
  --z-sheet: 60;
  --z-popover: 80;    /* Command search dropdown, Bell popover, User menu */
  --z-dialog: 100;    /* Login, Signup, AlertDialog with 4px light blur */
  --z-toast: 120;     /* Sonner toast notifications */
  --z-tooltip: 140;
}
```

---

## 3. Typography & `shadcn/typeset` Rules

### 3.1 Font Loading (No Next.js Needed)
Include in `<head>` of every HTML page:
```html
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?family=Geist:wght@400;500;600;700&family=Inter:wght@500;600;700&family=Montserrat:wght@400;500;600&display=swap" rel="stylesheet">
```

### 3.2 Type Scale
| Role | Font Family | Size | Weight | Line Height | Usage |
|---|---|---|---|---|---|
| Page Title (`H1`) | `Inter` | `24px` | `700` | `1.25` | Page headers |
| Section Heading (`H2`) | `Inter` | `18px` | `600` | `1.3` | Heatmap, News, Section titles |
| Card Title (`H3`) | `Inter` | `15px` | `600` | `1.35` | Bento card headers |
| Body / Descriptions | `Montserrat` | `16px` *(compact UI: `14px`)* | `400` / `500` | `1.5` *(typeset: `1.75`)* | Descriptions, news, insights |
| UI Labels / Tabs | `Inter` | `13px` | `500` / `600` | `1.2` | Nav tabs, buttons, badges |
| Prices / Tickers / Stats | `Geist` | `13px`–`24px` | `500` / `600` | `1.2` | LTP, `%`, P&L, Greeks, NAV |
| Micro / Metadata | `Inter` | `11px`–`12px` | `500` | `1.2` | Timestamps, `⌘K`, captions |

### 3.3 `shadcn/typeset` Preset (For Rich Text / Research / AI Insights)
Use `typeset.css` (from `https://ui.shadcn.com/typeset.css`) **only** on markdown/editorial surfaces (e.g., Stock Research Reports, AI Recommendation Rationale, News Detail Modal).
```css
.typeset-docs {
  --typeset-font-body: var(--font-body);
  --typeset-font-heading: var(--font-heading);
  --typeset-font-mono: var(--font-mono);
  --typeset-size: 16px;
  --typeset-leading: 1.75;
  --typeset-flow: 1.25em;
}
```
- Exclude interactive widgets inside a `.typeset` container using `.not-typeset` or `data-not-typeset`.

---

## 4. Aspect Ratio & Layout Geometry

Standardized from `shadcn/ui` `AspectRatio`:
- `16 / 9` (`aspect-ratio: 16 / 9`): Main Line/Area Minichart, Overview Chart, Media previews.
- `1 / 1` (`aspect-ratio: 1 / 1`): Stock logos (`28px` / `32px`), User avatar (`32px`), Icon buttons (`36px`).
- `4 / 3` (`aspect-ratio: 4 / 3`): Compact analytics cards when needed.

```css
.ui-aspect-16-9 { aspect-ratio: 16 / 9; width: 100%; overflow: hidden; }
.ui-aspect-square { aspect-ratio: 1 / 1; overflow: hidden; }
```

---

## 5. Iconography & Brand Assets (Lucide + LEVERAGE SVG)

### 5.1 Brand Logos (Reused from `StockMarket/StockMarket/frontend/`)
- **Desktop Header:** `Leverage_Horizontal_White.svg` (`height: 28px`)
- **Mobile / Compact Header:** `Leverage_Icon_White.svg` (`28px × 28px`)

### 5.2 Standard Lucide SVG Rules
All UI icons use inline `<svg>` from [lucide.dev](https://lucide.dev) with:
`xmlns="http://www.w3.org/2000/svg" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"`

| Surface / Action | Lucide Icon Name | Default Size |
|---|---|---|
| Global Search Bar | `search` | `16px` |
| Back Navigation | `arrow-left` | `15px` |
| Notifications | `bell` | `18px` |
| User Profile | `user` / `circle-user` | `18px` |
| Right Rail — Trade | `arrow-left-right` | `16px` |
| Right Rail — Option Chain | `layers` | `16px` |
| Positive / Negative Trend | `arrow-up-right` / `arrow-down-right` | `14px` |
| Dropdown / Select | `chevron-down` | `14px` |
| Watchlist Star | `star` | `15px` |
| Filters / Settings | `sliders-horizontal` | `15px` |
| Alert — Success / Info / Error | `check-circle-2` / `info` / `alert-triangle` | `16px` |
| Close Modal / Sheet | `x` | `16px` |

---

## 6. Global Page & Dashboard Layout Architecture

### 6.1 Global Shell (Every Page)
1. **Row 1 — Global Header (`56px`, sticky top):**
   - **Left:** LEVERAGE Logo + Brand Text (`Leverage_Horizontal_White.svg`).
   - **Center:** Global Search Bar (`ui-command-trigger`, max-width `460px`, `Search` icon + `"Search stocks, indices, mutual funds..."` + `<kbd class="ui-kbd">Ctrl K</kbd>`).
   - **Right:**
     - **Market Status Pill:** Live dot + `NSE LIVE` (green `#26A69A`) or `MARKET CLOSED` (muted/amber) + IST time (relocates cleanly above Ticker Tape on `< 768px` mobile).
     - **Bell (`bell` icon):** Unread count dot + click opens `.ui-popover` Notification Feed (Price Alerts, Executions, Expiry Today/Tomorrow, AI Signals) with `"Mark all read"`.
     - **User Profile (`user` icon / Avatar):** When signed out, opens the light-blur Auth `.ui-dialog` (Login / Sign Up). When signed in, shows initials + Paper Balance pill (`₹10,00,000`) + `.ui-dropdown` (`Profile`, `Portfolio`, `Settings`, `Sign Out`).
2. **Row 2 — Live Ticker Tape (`36px`):**
   - Auto-scrolling **right-to-left** (`translateX(0%) → translateX(-50%)`) continuous marquee of Indices (`NIFTY 50`, `SENSEX`, `BANK NIFTY`, `FINNIFTY`) + top Stocks (`RELIANCE`, `TCS`, `HDFCBANK`, `INFY`, etc.) with price & colored `%` badge. Pauses on hover.
3. **Row 3 — Primary Navigation Tabs (`44px`, `ui-tabs--line`):**
   - `HOME` · `STOCKS` · `MARKET` · `OPTIONS` · `MF` · `PORTFOLIO`
   - Active tab displays `2px` bottom indicator in `--brand-primary` (`#0077B6`) or `#FFFFFF` crisp underline.
4. **Row 4 — Global Subnav Back Bar (`40px`, Inner Pages Only):**
   - **Hidden** on `HOME` (`index.html`).
   - **Visible** on every inner page (`stocks.html`, `overview.html`, `market.html`, `options.html`, `mf.html`, `portfolio.html`, `news.html`, `screener.html`, etc.).
   - Left: `[ ← Back ]` button (`arrow-left` icon + `Back`, navigates via `history.back()` with fallback to `index.html`).
   - Right: `Breadcrumb` trail (e.g., `Home > Stocks > RELIANCE`).

### 6.2 Dashboard Bento Grid (Above the Fold — `HOME`)
Desktop (`≥ 1200px`) uses a 3-column bento grid + **1 slim far-right vertical action rail (`40px`)**:

| Column | Width | Top Module | Bottom Module |
|---|---|---|---|
| **Col 1 (Left)** | `42%` | **Index Minichart Card** (`NIFTY ▾` dropdown + Line/Area Chart + Peak/Low/Avg stats) | **Stock Recommendation Card** (Founder 3) |
| **Col 2 (Middle)** | `28%` | **Options Trade / Signal Card** (Founder 2) | **MF Recommendation Card** (Founder 2) |
| **Col 3 (Right)** | `30%` | **Split Market Pulse Card**: **Top Half** = Scrollable **Watchlist**; **Bottom Half** = Scrollable **Top Movers** with pill switches (`Gainers` \| `Losers` \| `Volume`) + Cap filter (`All Cap` / `Large Cap` / `Mid Cap` / `Small Cap`) beside it | *(Spans full height of Col 1+2)* |
| **Far-Right Rail** | `44px` | **Icon-only** vertical tool buttons (`arrow-left-right` for Quick Trade, `layers` for Option Chain) with left-side hover tooltips | Opens **Right Slide-Over Sheet** directly **over Col 3 (Watchlist)** with ticker search + quick order/chain |

- **Bottom Sticky / Strip Bar (under the Bento Grid — `.ui-pnl-bar`):**
  - **Collapsed (`44px`):** Shows `UNREALIZED P&L` total (`+₹4,250.00` in `--market-green` or `-₹...` in `--market-red`, `tabular-nums`), active position count badge (`3 Open`), `Auto-Execute` `.ui-switch`, and `[ ▲ View Positions ]` drop-up toggle.
  - **Expanded Drop-Up:** Smoothly expands upward (`max-height: 240px`) displaying active open positions with `CMP`, `Entry`, `SL/TP`, `[ Edit SL/TP ]`, and `[ Close ]` (which triggers `.ui-dialog` confirmation).
  - **Consistent State Rule:** If the user has zero open trades, displays `"No active paper trades — Open Trade panel →"` with a 1-click trigger for the right `TRADE` Sheet.

- **Card-to-Page Drilldown Rules (Every Bento Card Connects to Its Full Page):**
  - `NIFTY (Dropdown)` Minichart → `"Open Full Chart →"` opens `overview.html?ticker=...` (or `stock.html?ticker=...`).
  - `Stock Recommendation` → Card click/CTA opens `stocks.html` or `overview.html?ticker=...`.
  - `Options Trade` → Card CTA opens `options.html`.
  - `MF Recommendation` → Card CTA opens `mf.html`.
  - `Watchlist / Movers` row → Opens `overview.html?ticker=...` (and `★` button toggles Watchlist).
  - `Heatmap` sector tile → Filters adjacent `Stocks Movers` card in place; `"Full Market →"` opens `market.html`.
  - `Top News` headline → Opens News Reader `.ui-dialog` (styled with `.typeset .typeset-docs`); `"All News →"` opens `news.html`.

### 6.3 Lower Dashboard Section (Scrollable)
- **Left (`65%` width):** **Heatmap & Sector Movers** container:
  - Left side (`60%` of container): **Sector Heatmap** (proportional gradient green/red/neutral tiles for `IT`, `Banking`, `Auto`, `Pharma`, `Energy`, etc.).
  - Right side (`40%` of container): **Stocks Movers** list — dynamically filtered by whichever sector tile the user clicks (e.g., clicking `Banking` immediately lists top `Banking` movers).
- **Right (`35%` width):** **Top News** card (`ScrollArea` with clean sentiment-tagged headlines — no `ScanX` source badges).
- **Bottom:** Full-width **Global Footer** (LEVERAGE brand summary, quick links, disclaimer).

### 6.4 Responsive Breakpoints
- **Desktop (`≥ 1200px`):** Full 3-column Bento + `40px` Right Rail.
- **Tablet (`768px – 1199px`):** 2-column grid (Watchlist moves below Minichart/Options) + Right Sheet still slides from right.
- **Mobile (`< 768px`):** Single-column stack; `TRADE` / `OPTION CHAIN` become a sleek bottom floating pill; Navigation tabs scroll horizontally (`overflow-x: auto`).

### 6.5 Ticker Overview Page Architecture (`overview.html`)
Follows the dedicated **Ticker Overview Wireframe**:
1. **Top Line Tabs (`ui-tabs--line`):** `OVERVIEW` · `FUNDAMENTALS` · `OUR ANALYSIS` · `NEWS`.
2. **Main Overview Card (Left ~72%):**
   - **Header Row:** Large Ticker Symbol (`RELIANCE`), `SECTOR` badge, `LTP`, `OHLC` + `52 Week Low / High`, `Market Cap`, `All-Time` / timeframe selector (`1D | 1W | 1M | 1Y | ALL`).
   - **Header Actions:** `[ ADD TO WATCHLIST ]` + **`[ OPEN CHART ]`** (navigates to `chart.html?ticker=...` with Trade sidebar open by default) + **`[ TRADE ]`** (opens right-side Trade Sheet directly on Overview).
   - **Line Chart:** Clean Line/Area chart (`16/9` / `290px`) with Peak/Low/Avg footer.
3. **Bottom Split Row (Left ~72%):**
   - **Left (~58%):** `RECOMMENDATION` card with **`[ WHY ? ]`** button (opens `.typeset` AI rationale breakdown).
   - **Right (~42%):** `NEWS` card strictly filtered for **only that ticker** (clicking opens `.typeset` article modal).
4. **Right Sidebar (Split `WATCH` + `Top Movers` Panel + Far-Right Icon Rail):**
   - Collapsible split panel matching Dashboard Col 3 (`WATCH` on top with **`✕`** button, `Top Movers` with `Gainers | Losers | Volume` + `All/Large/Mid/Small Cap` filter on bottom).
   - Far-right bottom-aligned icon rail (`Quick Trade` above `Option Chain`) slides `.ui-sheet` right over the panel.
   - Note: Overview & Chart pages use the slim `[ ← Back ]` bar without right-side breadcrumbs (`Home / Stocks / ...`).

---

## 7. Standardized `shadcn/ui` Component Library (Vanilla HTML / CSS / JS)

All components live in `StockMarket/fronted/css/ui-components.css` and `StockMarket/fronted/js/ui-components.js`.

### 7.1 Card (`.ui-card`)
```html
<section class="ui-card">
  <header class="ui-card-header">
    <div>
      <h3 class="ui-card-title">Stock Recommendations</h3>
      <p class="ui-card-desc">AI-screened high-conviction setups</p>
    </div>
    <span class="ui-badge ui-badge--green">Bullish</span>
  </header>
  <div class="ui-card-content">...</div>
  <footer class="ui-card-footer">...</footer>
</section>
```
```css
.ui-card {
  background: var(--bg-card);
  border: 1px solid var(--border-default);
  border-radius: var(--radius-md);
  color: var(--text-primary);
  display: flex;
  flex-direction: column;
}
.ui-card-header { padding: 14px 16px 10px; display: flex; justify-content: space-between; align-items: flex-start; gap: 12px; }
.ui-card-title { font-family: var(--font-heading); font-size: 15px; font-weight: 600; margin: 0; }
.ui-card-desc { font-family: var(--font-body); font-size: 12px; color: var(--text-secondary); margin: 2px 0 0; }
.ui-card-content { padding: 0 16px 16px; flex: 1; }
.ui-card-footer { padding: 10px 16px; border-top: 1px solid var(--border-default); display: flex; align-items: center; justify-content: space-between; }
```

### 7.2 Tabs (`.ui-tabs` — Pill & `line` Variants)
- **Pill Tabs** (inside cards: `Watchlist | Top Gainer | Top Volume | Top Losers`):
  - Track: `background: var(--bg-muted); padding: 3px; border-radius: var(--radius-sm);`
  - Active trigger: `background: var(--bg-elevated); color: var(--text-primary); box-shadow: var(--shadow-sm);`
- **Line Tabs** (`variant="line"` for main nav: `HOME | STOCKS | MARKET | OPTIONS | MF | PORTFOLIO`):
  - Track: `border-bottom: 1px solid var(--border-default); gap: 20px;`
  - Active trigger: `color: var(--text-primary); border-bottom: 2px solid var(--brand-primary);`

### 7.3 Buttons (`.ui-btn`)
- `.ui-btn--primary`: `background: var(--brand-primary); color: #fff;` (hover: `var(--brand-hover)`)
- `.ui-btn--buy`: `background: var(--market-green); color: #fff;`
- `.ui-btn--sell`: `background: var(--market-red); color: #fff;`
- `.ui-btn--outline`: `background: transparent; border: 1px solid var(--border-strong); color: var(--text-primary);`
- `.ui-btn--ghost`: `background: transparent; color: var(--text-secondary);` (hover: `background: var(--bg-elevated); color: var(--text-primary);`)
- `.ui-btn--icon`: `width: 34px; height: 34px; padding: 0; display: inline-grid; place-items: center;`

### 7.4 Badges (`.ui-badge`)
- Variants: `--default`, `--secondary`, `--outline`, `--green` (`--market-green-soft` bg + `--market-green` text + `--market-green-border`), `--red` (`--market-red-soft` bg + `--market-red` text + `--market-red-border`), `--amber` (`--status-warning-soft`).
- Always `border-radius: var(--radius-pill); font-size: 11px; font-weight: 600; padding: 2px 8px;`.

### 7.5 Alert (`.ui-alert`)
Matches `shadcn/ui` Alert composition: Icon + `AlertTitle` + `AlertDescription` + `AlertAction`:
- Variants: `--default`, `--destructive` (`--market-red-soft` + `--market-red-border`), `--success` (`--market-green-soft`), `--amber` (`--status-warning-soft`).

### 7.6 Alert Dialog & Auth Modal (`.ui-dialog-backdrop` — Light Blur)
Used for **Login**, **Sign Up**, and **Destructive Confirmations** (e.g., Close Position, Reset Portfolio):
```css
.ui-dialog-backdrop {
  position: fixed;
  inset: 0;
  z-index: 100;
  background: var(--backdrop-light-blur); /* rgba(10, 10, 11, 0.55) */
  backdrop-filter: blur(var(--backdrop-blur-px)); /* 4px light blur */
  display: grid;
  place-items: center;
}
.ui-dialog {
  width: min(420px, 92vw);
  background: var(--bg-card);
  border: 1px solid var(--border-strong);
  border-radius: var(--radius-lg);
  padding: 24px;
  box-shadow: var(--shadow-lg);
}
```

### 7.7 Right Vertical Rail & Slide-Over Sidebar (`.ui-sheet` — `shadcn/ui` Sheet Pattern)

Used on the Dashboard (`TRADE` & `OPTION CHAIN`) **and standardized as the single reusable right-sidebar pattern for every page** (e.g., Quick Trade, Option Chain, Filters, Stock Inspector).

#### Anatomy & Behavior Rules
1. **Far-Right Vertical Action Rail (`.ui-rail`):**
   - Fixed `44px` wide vertical icon strip on the far right of the Bento Grid (`border: 1px solid var(--border-default); background: var(--bg-card);`).
   - Contains **icon-only** `34×34px` square trigger buttons anchored at the **bottom** of the rail (`justify-content: flex-end;`), with `Quick Trade` (`arrow-left-right`) above `Option Chain` (`layers`) — no rotated text labels on the rail.
   - Hovering the mouse over an icon displays a crisp left-side tooltip (`data-tooltip-left="Quick Trade"` / `"Option Chain"`).
   - Active trigger highlights with `border-color: var(--brand-primary)` and `--brand-soft` background.
2. **Slide-Over Right Sheet (`.ui-sheet`):**
   - Slides in from the right (`transform: translateX(100%)` → `translateX(0)`) **directly over the Watchlist column (Col 3)** without shifting Col 1 (Minichart) or Col 2 (Options/MF).
   - Desktop width: `360px` (or `min(360px, 32vw)`, anchored `right: 40px` beside the rail); Mobile width: `100vw` (`right: 0`).
   - **Swap Rule:** If `TRADE` is open and the user clicks `OPTION CHAIN`, the sheet stays open and swaps content immediately (`data-panel="option-chain"`). Clicking the active rail button again, clicking `X`, or pressing `Esc` closes the sheet.
   - Inside the sheet: `SheetHeader` (Title + Close `X`) → **Ticker Search (`ui-command` input)** to pick any stock/contract → **Mode Content** (Quick Buy/Sell order ticket OR Quick Option Chain) → `SheetFooter` (Primary action button).

```html
<!-- Far-Right Vertical Icon Rail -->
<aside class="ui-rail" aria-label="Quick Trading Tools">
  <button class="ui-rail-btn" data-sheet-trigger="trade" data-tooltip-left="Quick Trade" aria-label="Quick Trade" aria-expanded="false">
    <svg data-icon="arrow-left-right"></svg>
  </button>
  <button class="ui-rail-btn" data-sheet-trigger="option-chain" data-tooltip-left="Option Chain" aria-label="Option Chain" aria-expanded="false">
    <svg data-icon="layers"></svg>
  </button>
</aside>

<!-- Slide-Over Right Sheet (Covers Watchlist Area Only) -->
<aside class="ui-sheet" id="rightActionSheet" data-open="false" data-panel="trade" aria-hidden="true">
  <header class="ui-sheet-header">
    <div>
      <h3 class="ui-sheet-title" id="sheetTitle">Quick Trade</h3>
      <p class="ui-sheet-desc">Search any ticker to place a paper order</p>
    </div>
    <button class="ui-btn ui-btn--ghost ui-btn--icon" data-sheet-close aria-label="Close">
      <svg data-icon="x"></svg>
    </button>
  </header>
  <div class="ui-sheet-body ui-scroll">
    <!-- Reusable Ticker Search + Order Form or Option Chain -->
  </div>
  <footer class="ui-sheet-footer">
    <button class="ui-btn ui-btn--primary" style="width:100%">Place Paper Order</button>
  </footer>
</aside>
```
```css
.ui-rail {
  width: 40px;
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 8px 4px;
  background: var(--bg-card);
  border: 1px solid var(--border-default);
  border-radius: var(--radius-md);
}
.ui-rail-btn {
  writing-mode: vertical-rl;
  transform: rotate(180deg);
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 12px 6px;
  font-family: var(--font-heading);
  font-size: 11px;
  font-weight: 600;
  letter-spacing: 0.06em;
  color: var(--text-secondary);
  background: transparent;
  border: 1px solid transparent;
  border-radius: var(--radius-sm);
  cursor: pointer;
}
.ui-rail-btn[aria-expanded="true"] {
  color: var(--text-primary);
  background: var(--brand-soft);
  border-color: var(--brand-primary);
}
.ui-sheet {
  position: absolute; /* Anchored inside Bento Grid wrapper so it covers Col 3 (Watchlist) only */
  top: 0;
  right: 48px; /* Leaves 40px rail + 8px gap visible */
  bottom: 0;
  width: var(--col3-width, 360px);
  z-index: 60;
  background: var(--bg-card);
  border: 1px solid var(--border-strong);
  border-radius: var(--radius-md);
  box-shadow: var(--shadow-lg);
  display: flex;
  flex-direction: column;
  transform: translateX(calc(100% + 56px));
  opacity: 0;
  pointer-events: none;
  transition: transform 0.22s cubic-bezier(0.16, 1, 0.3, 1), opacity 0.18s ease;
}
.ui-sheet[data-open="true"] {
  transform: translateX(0);
  opacity: 1;
  pointer-events: auto;
}
@media (max-width: 767px) {
  .ui-sheet { position: fixed; inset: 0 0 0 auto; right: 0; width: 100vw; border-radius: 0; }
}
```

---

### 7.8 Global Search Bar (`.ui-command` — `shadcn/ui` Command Pattern)

Centered in the Global Header on **every page**. Uses `shadcn/ui` `Command` anatomy (`CommandInput` → `CommandList` → `CommandEmpty` → `CommandGroup` → `CommandItem` → `CommandShortcut`).

- **Trigger / Input:** Max width `460px` on desktop, `100%` compact on mobile. Shows `Search` icon (`16px`), placeholder `"Search stocks, indices, mutual funds..."`, and `<kbd class="ui-kbd">Ctrl K</kbd>`.
- **Keyboard Navigation:**
  - `Ctrl+K` or `⌘K` anywhere on the page focuses the search input and opens `.ui-command-list`.
  - `ArrowDown` / `ArrowUp` highlights items; `Enter` navigates to `overview.html?ticker=...` (or `options.html` / `mf.html`); `Esc` closes the dropdown.
- **Grouped Results:** Always grouped into `Indices`, `Stocks`, and `Mutual Funds`, showing Symbol + Name + Price + `%` Badge (`--market-green` / `--market-red`).

```html
<div class="ui-command" id="globalSearch">
  <div class="ui-command-input-wrap">
    <svg data-icon="search"></svg>
    <input type="text" class="ui-command-input" placeholder="Search stocks, indices, MF..." autocomplete="off" />
    <kbd class="ui-kbd">Ctrl K</kbd>
  </div>
  <div class="ui-command-list ui-scroll" hidden>
    <div class="ui-command-group" data-group="Stocks">
      <div class="ui-command-heading">Stocks</div>
      <a class="ui-command-item" href="overview.html?ticker=RELIANCE">
        <span><strong>RELIANCE</strong> <small>Reliance Industries</small></span>
        <span class="ui-mono ui-text-green">₹2,945.20 (+1.42%)</span>
      </a>
    </div>
    <div class="ui-command-empty" hidden>No matching symbols found.</div>
  </div>
</div>
```

---

### 7.9 Global Back Button & Breadcrumb Bar (`.ui-back-bar`)

Standardized across **all inner pages** (never shown on `HOME` / `index.html`).

- **Behavior:** Clicking `Back` calls `window.history.back()` when `document.referrer` is within LEVERAGE; otherwise safely navigates to `index.html`.
- **Right Side:** Displays `.ui-breadcrumb` showing current hierarchy (e.g., `Home > Stocks > RELIANCE`).

```html
<div class="ui-back-bar">
  <button type="button" class="ui-btn ui-btn--ghost ui-back-btn" onclick="leverageGoBack()">
    <svg data-icon="arrow-left"></svg>
    <span>Back</span>
  </button>
  <nav class="ui-breadcrumb" aria-label="Breadcrumb">
    <a href="index.html">Home</a>
    <span class="ui-breadcrumb-sep">/</span>
    <a href="stocks.html">Stocks</a>
    <span class="ui-breadcrumb-sep">/</span>
    <span class="ui-breadcrumb-current">RELIANCE</span>
  </nav>
</div>
```
```css
.ui-back-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 6px 0;
  margin-bottom: 12px;
  border-bottom: 1px solid var(--border-default);
}
.ui-back-btn { height: 30px; padding: 0 10px; font-size: 13px; gap: 6px; }
.ui-breadcrumb { display: flex; align-items: center; gap: 8px; font-size: 12px; color: var(--text-secondary); }
.ui-breadcrumb a { color: var(--text-secondary); text-decoration: none; }
.ui-breadcrumb a:hover { color: var(--text-primary); }
.ui-breadcrumb-current { color: var(--text-primary); font-weight: 600; }
```

---

### 7.10 Supporting Institutional Components
| Component | Class Prefix | Where Used in LEVERAGE |
|---|---|---|
| **Table / Data Table** | `.ui-table` | Option Chain, Portfolio Holdings, Screener, MF Compare, Trade History |
| **Toggle Group** | `.ui-toggle-group` | Chart Timeframes (`1D 1W 1M 1Y`), `BUY \| SELL`, `Line \| Candle` |
| **Switch** | `.ui-switch` | `Auto-Execute` in Unrealized P&L bar, OI overlay toggles |
| **Slider** | `.ui-slider` | Screener P/E & Market Cap range, MF risk/return filters |
| **Progress** | `.ui-progress` | AI Recommendation Confidence %, Portfolio Allocation, PCR bar |
| **Tooltip** | `[data-tooltip]` | Explanations for IV, Delta, Theta, P/E, Sharpe Ratio, Alpha |
| **Popover** | `.ui-popover` | Header Bell notifications, Quick filter menus |
| **Dropdown / Select** | `.ui-select`, `.ui-dropdown` | `NIFTY ▾` minichart selector, User Profile menu |
| **Scroll Area** | `.ui-scroll` | Thin `6px` dark scrollbar for Watchlist, Movers, Top News |
| **Skeleton** | `.ui-skeleton` | Loading placeholders matching exact card/table dimensions |
| **Empty State** | `.ui-empty` | Zero results in Watchlist, Positions, Search, Screener |
| **Sonner Toast** | `.ui-toast-container` | Non-blocking bottom-right confirmations (Order Placed, Watchlist Updated) |
| **Pagination** | `.ui-pagination` | Screener, MF Directory, Trade History |
| **Breadcrumb** | `.ui-breadcrumb` | Inner pages (`Home > Stocks > RELIANCE`) |
| **Accordion** | `.ui-accordion` | Stock Fundamentals, MF Expense/Holdings, FAQs |
| **Separator** | `.ui-separator` | Crisp `1px` horizontal/vertical dividers |
| **Kbd** | `.ui-kbd` | `⌘K` / `Ctrl+K` in search bar, `Esc` hints |

#### Standard Copy-Ready Snippets (Table, Form Input, Switch, Toast, Footer)

```html
<!-- Data Table (Option Chain, Holdings, Screener, MF Compare) -->
<div class="ui-table-wrap ui-scroll">
  <table class="ui-table">
    <thead>
      <tr>
        <th>Symbol</th>
        <th class="is-num">Qty</th>
        <th class="is-num">LTP</th>
        <th class="is-num">P&amp;L</th>
      </tr>
    </thead>
    <tbody>
      <tr>
        <td><strong>TCS</strong></td>
        <td class="is-num ui-mono">15</td>
        <td class="is-num ui-mono">₹4,120.50</td>
        <td class="is-num ui-mono ui-text-green">+₹1,840.00</td>
      </tr>
    </tbody>
  </table>
</div>

<!-- Form Input + Switch -->
<input class="ui-input" type="number" placeholder="Quantity (e.g. 10)" />
<label class="ui-switch">
  <input type="checkbox" checked />
  <span class="ui-switch-track"></span>
  <span class="ui-switch-label">Auto-Execute</span>
</label>

<!-- Global Footer (Every Page Bottom) -->
<footer class="ui-footer">
  <div class="ui-footer-inner">
    <span><strong>LEVERAGE</strong> — Institutional Stock Market Intelligence (Paper &amp; Analytics Platform)</span>
    <nav class="ui-footer-links">
      <a href="stocks.html">Stocks</a>
      <a href="options.html">Options</a>
      <a href="mf.html">Mutual Funds</a>
      <a href="portfolio.html">Portfolio</a>
      <a href="news.html">News</a>
    </nav>
    <span class="ui-footer-note">Educational &amp; Research Simulation Only • Not SEBI Registered Investment Advice</span>
  </div>
</footer>
```
```css
.ui-table { width: 100%; border-collapse: collapse; font-size: 13px; }
.ui-table th { position: sticky; top: 0; background: var(--bg-card); color: var(--text-secondary); font-weight: 600; text-align: left; padding: 10px 12px; border-bottom: 1px solid var(--border-default); }
.ui-table td { padding: 10px 12px; border-bottom: 1px solid var(--border-default); }
.ui-table tr:hover td { background: rgba(255, 255, 255, 0.03); }
.ui-table .is-num { text-align: right; font-variant-numeric: tabular-nums; }
.ui-input { width: 100%; height: 36px; padding: 0 12px; background: var(--bg-canvas); border: 1px solid var(--border-strong); border-radius: var(--radius-sm); color: var(--text-primary); font-family: var(--font-body); font-size: 13px; }
.ui-input:focus { outline: none; border-color: var(--brand-primary); box-shadow: 0 0 0 2px var(--brand-soft); }
.ui-toast-container { position: fixed; right: 20px; bottom: 20px; z-index: var(--z-toast); display: flex; flex-direction: column; gap: 8px; }
.ui-footer { border-top: 1px solid var(--border-default); margin-top: 32px; padding: 20px 0; color: var(--text-muted); font-size: 12px; }
```

---

### 7.11 Input OTP (`.ui-otp`) & Auth Cards (`login-03` / `signup-01`)
- **Login (`login.html` & Auth Modal):** Follows `shadcn/ui` `login-03` pattern — brand logo header + centered dark card (`Welcome back`), `Login with Apple` & `Login with Google` outline buttons, `"Or continue with"` divider, `Email`, `Password` + `"Forgot your password?"`, crisp high-contrast primary `Login` button (`#FFFFFF` bg / `#000000` text), and `"Don't have an account? Sign up"`.
- **Sign Up (`register.html` & Auth Modal):** Follows `shadcn/ui` `signup-01` pattern — `Create an account`, `Full Name`, `Email` (`m@example.com`), `Password` (`Must be at least 8 characters long.`), `Confirm Password`, primary `Create Account` button, `Sign up with Google`, and `"Already have an account? Sign in"`.
- **Light Blur Backdrop:** When opened on the dashboard or standalone auth pages, displays the dashboard faintly behind a `4px` light blur (`rgba(10, 10, 11, 0.55)`).
- **Input OTP (`.ui-otp`):** Follows `shadcn/ui` `InputOTP` anatomy (`InputOTP` → `InputOTPGroup` × 2 → `InputOTPSeparator` → 6 `InputOTPSlot` boxes). Supports auto-advance, `Backspace` retreat, arrow keys, 6-digit clipboard paste, and `aria-invalid="true"` error highlight.
```html
<div class="ui-otp" data-otp-length="6">
  <div class="ui-otp-group">
    <input class="ui-otp-slot" maxlength="1" inputmode="numeric" aria-label="Digit 1" />
    <input class="ui-otp-slot" maxlength="1" inputmode="numeric" aria-label="Digit 2" />
    <input class="ui-otp-slot" maxlength="1" inputmode="numeric" aria-label="Digit 3" />
  </div>
  <span class="ui-otp-sep">-</span>
  <div class="ui-otp-group">
    <input class="ui-otp-slot" maxlength="1" inputmode="numeric" aria-label="Digit 4" />
    <input class="ui-otp-slot" maxlength="1" inputmode="numeric" aria-label="Digit 5" />
    <input class="ui-otp-slot" maxlength="1" inputmode="numeric" aria-label="Digit 6" />
  </div>
</div>
```

---

## 8. Data Visualization Rules

### 8.1 Line / Area Chart (Dashboard Minichart & Overview Page)
- **Line Color:** `--market-green` (`#26A69A`) when period change ≥ 0; `--market-red` (`#F23645`) when < 0.
- **Area Fill:** Vertical linear gradient from `rgba(38,166,154,0.22)` (or red `0.22`) at top to `0.0` at bottom.
- **Grid:** Subtle dotted horizontal/vertical lines (`rgba(255, 255, 255, 0.06)`).
- **Card Header & Footer:** Big metric value (`Geist`, `24px`, `tabular-nums`), `%` badge, period selector (`Past 1D / 1W / 1M / 1Y`), and footer summary (`Peak` · `Low` · `Avg`).

### 8.2 Sector Heatmap (Gradient Mapping)
- Proportional tiles grouped by sector (`IT`, `Banking`, `Auto`, `Pharma`, `Energy`, `FMCG`, `Metal`, `Infra`).
- Color scale: Strong gain (`#15803D` / `#26A69A`), Mild gain (`rgba(38,166,154,0.45)`), Neutral (`#27272A`), Mild loss (`rgba(242,54,69,0.45)`), Strong loss (`#B91C1C` / `#F23645`).
- **Interactive Rule:** Clicking any sector tile highlights that tile and updates the adjacent **Stocks Movers** panel with that sector's top movers.

---

## 9. Planned Folder Structure (`StockMarket/fronted/`)

```text
StockMarket/fronted/
├── UI_RULEBOOK.md          # This master specification
├── assets/
│   ├── Leverage_Horizontal_White.svg
│   ├── Leverage_Icon_White.svg
│   └── logos/              # Stock & MF brand icons
├── css/
│   ├── tokens.css          # Color, font, spacing, radius, shadow vars
│   ├── typeset.css         # shadcn/typeset markdown & editorial styling
│   ├── ui-components.css   # All .ui-* shadcn-matched components
│   └── layout.css          # Global header, ticker tape, bento grid, rail, footer
├── js/
│   ├── icons.js            # Lucide inline SVG registry
│   ├── ui-components.js    # Tabs, Sheet, Dialog, Command, Toast, Dropdown, Tooltip
│   ├── mock-data.js        # Hardcoded realistic NSE/BSE, Options, MF, Portfolio, News data
│   └── chart-helpers.js    # Shared Line/Area & Heatmap builders
└── pages/ (or root HTML)
    ├── index.html          # Dashboard (HOME)
    ├── stocks.html         # Stocks Directory & Screener
    ├── overview.html       # Stock Overview (Line Chart + Fundamentals + News)
    ├── market.html         # Market Movers & Full Heatmap
    ├── options.html        # Options Analytics & Option Chain (Founder 2)
    ├── mf.html             # Mutual Fund Intelligence (Founder 2)
    ├── portfolio.html      # Portfolio Intelligence & Paper Trading (Founder 3)
    ├── news.html           # Market & Stock News
    ├── login.html          # Standalone Login (login-03 + OTP)
    └── register.html       # Standalone Sign Up (signup-01 + OTP)
```

---

## 11. Dashboard Rules — Open Layout, Shared Side Panel, Tool Strip

These rules apply to **every page that shows a Watchlist / Top Movers** (Dashboard, Overview, and any future page). Follow them exactly so all pages feel like one dashboard.

### 11.1 Open layout — no boxes
- Panels use the **same black as the page**. Separate them with **1px `--border-default` hairlines only**. No card fills, no rounded boxes, no shadows, no badge "pills" for plain data.
- Key/value data (fundamentals, target/stop/upside) is a **hairline-separated grid** (`.ov-stats`), never a bordered box per value.
- Status/sentiment/rating labels use `.ui-signal[data-tone="up|down|watch"]` (dot + text). Do **not** use `ui-badge--green/red` for them. Prices and % changes are plain coloured text (`ui-text-green` / `ui-text-red`), not badges.
- Do not use inline `style="..."` for layout or colour. Add a class in `layout.css`.

### 11.2 Page skeleton (copy exactly)
```html
<main class="page-shell">
  <div class="bento-wrapper">
    <div class="dash-main"> ...page content (sections split by hairlines)... </div>
    <div class="dash-side-spacer" aria-hidden="true"></div>
    <aside class="dash-side"> <aside class="ui-sheet" id="rightActionSheet">...</aside> </aside>
    <aside class="ui-rail" aria-label="Quick tools"></aside>
  </div>
</main>
<script src="js/ui-components.js"></script>
<script src="js/tool-panels.js"></script>
<script src="js/side-panel.js"></script>
```
`<body class="rail-md has-side-rail">`. Boot: `UI.initShell(...)`, `UI.initRightSheet({ onPanelChange })`, then `LEVERAGE_SIDEPANEL.init({ activeSymbol })`.

### 11.3 Watchlist + Top Movers = one shared component
- **Never hand-write a watchlist or movers list in a page.** Mount it with `LEVERAGE_SIDEPANEL.init()` (`js/side-panel.js`). Fixing it there fixes every page.
- Table spec: columns **Symbol · Last · Chg · Chg%** (Volume tab swaps Chg → Vol), sticky 28px header, 38px rows, hairline row dividers, no mini line charts, no logos, star visible on hover (always when starred).
- The panel is **fixed** on ≥1200px: top = `--panel-top` (aligned under the Home/Market nav row, not the ticker tape), bottom = the P&L bar. It never scrolls with the page. Watchlist and Top Movers split with the shadcn Resizable handle (drag, arrow keys, double-click reset; size remembered).
- Pass `activeSymbol` on a stock page so the viewed row is highlighted.
- Below 1200px the panel drops below the main content (single column, order: main, side panel, footer). There is no "close X" on it.

### 11.4 Right tool strip (rail)
- The strip is **built by `ui-components.js`** (`RAIL_TOOLS`). Pages ship an **empty** `<aside class="ui-rail">`. Order: **Calendar, Alerts** at the top; **Trade, Option Chain** at the bottom.
- Every tool opens the **same slide-over sheet** over the side panel. Calendar/Alerts render via `LEVERAGE_TOOLS.render(panel, ctx)` — a page's sheet renderer must call it first and return if it handled the panel.
- To add a tool: add an icon in `icons.js`, an entry in `RAIL_TOOLS`, a renderer in `tool-panels.js`. Never add per-page buttons.
- Hover labels (`data-tooltip-left`) must appear **above** the side panel: rail z-index (68) > side panel (66); tooltip 140.

### 11.5 Z-index scale (do not invent new values)
sheet 60 · side panel 66 · rail 68 · P&L bar 70 · ticker tape 75 · popover 80 · nav pill 85 · header 90 · dialog 100 · toast 120 · tooltip 140.

### 11.6 Pinned chrome
Header (sticky) → ticker tape (sticky, opaque) → nav row. When the nav row scrolls away, the glass **nav pill** appears. The P&L bar is fixed at the bottom on every page (glass: `--glass-bg`, `--glass-filter`). Content must never sit under it: leave `--pnl-bar-h` of bottom space.

### 11.7 Controls
Use the control scale: `--ctl-h-sm` 28px, `--ctl-h-md` 32px, `--ctl-radius` 6px, `--avatar-size` 24px. Every button, select, toggle in the same row has the **same height**. No hover/selection may change an element's size (no layout jitter).

### 11.7b Chart page (`chart.html`)
- Full-height terminal: one slim toolbar (symbol, timeframe, chart type, `fx` Indicators, Trade), docked drawing toolbar, chart. No boxes, no buttons under the chart.
- The drawing/indicator engines live in `js/chart-pro/` (copied from the live frontend; edit only the look, never the behaviour). Page glue is `js/chart-page.js`, which publishes `window.bigChart`, `bigCandleSeries`, `_chartCandles`, `currentTicker`.
- Drawing-toolbar icons follow TradingView: 28×28 viewBox, thin outlines, hollow anchor nodes, no filled blobs. Icons carry their own fills; the root svg is forced `fill:none` in `css/chart-page.css` (the inner `<g fill>` of `_tv` icons overrides it). Sidebar order: Cursor, Lines, Fib, Patterns, Projection, Brush, Text, Emoji, Ruler/Zoom, Magnet, Stay-in-drawing, Lock, Hide, Remove.
- Tool icons are TradingView's own 28×28 paths wrapped by `_tv()` in `toolbarConfig.js` (filled, `fill-rule: nonzero`); `_s()` stroke icons are only for tools TradingView has no icon for. Every icon sits in the same 28-unit grid, so never rescale one icon on its own: sizes only change through the shared `.submenu-item-icon` / rail CSS.
- Flyout menus (`.drawing-submenu`) are **near-opaque** (`rgba(9,9,11,.985)`): chart text or price lines must never show through. The tool in use is a white pill with dark text (`.submenu-item.active`); hover is the subtle grey. The highlight is owned by `drawing-toolbar.js` (`updateActiveHighlights`) and re-applied from `ToolManager.updateUI()` — do not clear `.active` anywhere else.
- Cursors flyout (TradingView order): Cross · Horizontal cursor · Vertical cursor · Dot · Arrow · Demonstration, divider, Eraser. The chosen pointer is remembered (and restored after reload) and comes back after every drawing tool. **Eraser is momentary**: a click removes the drawing under the pointer, it stays active until another tool or Esc, and Esc returns to the previous pointer. Demonstration = Cross lines + a translucent red disc (`rgba(242,54,69,.4)`, 30px) under the pointer.
- Watchlist + Top Movers are hidden by default; the rail's single **Watchlist** button (`<body data-rail-watchlist>`) shows/hides the same shared panel. The slide-over sheet is `position: fixed` and docked against the strip (`right: var(--rail-w)`) so it can never clip.

- **Fib / Gann drawing colours (TradingView parity)**: a banded fill takes the colour of the level *above* it (not below) at ~0.30 opacity (Gann Box 0.14-0.22). Fib Arcs levels are 0.236 / 0.382 / 0.5 / 0.618 / 0.786 / 1 / 1.618 / 2.618 using the retracement palette. Fib Wedge and Pitchfan are apexed on point 1; Fib Spiral also draws a ray through point 2.

- **Gann squares**: Gann Square grows from point 1 towards point 2 with side = the larger of |dx|/|dy|. Gann Square Fixed uses grid unit = distance P1-P2 and a 5 x 5 box anchored at P1; its second handle stays on P2.

- **Shape / pattern / text default colours (TradingView, measured)**: Rectangle border `#f8bbd0` + fill `#9c27b0` 20%; Circle `#ff9800` + 20%; Triangle `#089981` + 20%; Rotated rectangle `#4caf50` + 20%; Parallel channel `#2962ff` 20%; Flat top/bottom `#ff9800` 20%; Disjoint channel `#089981` 20%; Regression trend fills 30%; XABCD lines/labels `#ec407a` on a `#b39ddb` ~22% wash (Cypher `#2962ff`, ABCD `#089981`, Triangle pattern `#7e57c2`); Text `#2962ff`; Comment solid `#2962ff`; Callout `#0097a7` at 70%, white text.

- **Shade (background) colour is independent of the line colour**: drawings with a shaded area (all patterns except ABCD / Three Drives, plus Rectangle, Rotated rectangle, Circle, Ellipse, Triangle, Arc, the channels and Pitchfork) show a bucket button in the floating bar and a Background row (swatch + opacity) in Settings -> Style. Changing the line colour never recolours the shade; a pattern still borrowing the line colour freezes its current shade first. The bucket palette's opacity slider is the shade opacity (`style.fillOpacity`); the pencil palette's slider stays the whole-drawing opacity.

- **More measured defaults**: Ellipse `#f23645` + 20% fill; Head and shoulders `#089981`; Three drives `#7e57c2`; Info line / Trend angle `#2962ff`; Schiff / Modified Schiff / Inside pitchforks share the Pitchfork palette. **Note** is a two-point tool (dot on the chart point, thin leader line, dark `#2a2e39` label starting at point 2, grey "Add text" placeholder) and opens the text editor right after placing. Known gap: TradingView places an Ellipse with 3 clicks (two diameter ends, then the height); ours is a 2-point drag.

- **Buttons share one look - the Trade button**: outline, 28px (`--ctl-h-sm`), 6px radius, `--border-strong`, 12px / 600. That covers `ui-btn--outline ui-btn--sm`, the Back button (now outline, not ghost), the chart toolbar's `.ch-fx` buttons (timeframe, Indicators, Positions) and page actions like Reset Filters / New Paper Order. The 32px header controls (bell, account) are the only intentional exception.
- **Global search**: the results list must stay `position: absolute` under the box (`.ui-command .ui-command-list` - `.ui-scroll` used to override it and push the header). It is at least 400px wide, rows are one line, and clicking anywhere outside (or Esc) closes the list, blurs the box and empties it.
- **Ticker tape**: hovering a ticker lifts it (`translateY(-2px) scale(1.04)` + soft shadow) and pauses the tape.
- **Positions**: pages show open positions in the bottom P&L bar's drop-up, which is real glass (the bar's own glass lives on `::before` so the drop-up can blur the page). The chart page passes `hidePnlBar: true` - no bottom bar there; a **Positions** button next to Indicators opens a docked panel under the chart (`#chPositions`, same table via `data-pnl-mirror`, with Auto-Execute and the live unrealized P&L).

- **Positions drop-up = black glass**: on every page the arrow on the P&L bar opens a drop-up that sits flush on the bar (no gap, no seam line) in pure black glass (`rgba(0,0,0,.62)` + `blur(22px) saturate(1.4)`, faint white 10% edge). No white sheen - it must read black, not grey. The chart page's Positions panel uses the same material. **Chart page**: the Positions panel has a drag strip on its top edge (row-resize; double-click or Home resets; Up/Down arrows nudge); the height is kept in `localStorage` key `leverage_ch_pos_h`, with at least 120px for the panel and 170px left for the chart.

- **Trade / Option Chain / Calendar / Alerts sheet**: with the Watchlist + Top Movers panel open, the sheet opens exactly on top of it (same left, width and height - `side-panel.js` publishes `--sheet-left` / `--sheet-w`); with the panel closed it docks against the tool strip as before.

### 11.8 Checklist addendum
- [ ] No boxed cards on the page body; hairlines only.
- [ ] Watchlist/Top Movers come from `LEVERAGE_SIDEPANEL`, not page code.
- [ ] Rail is empty in HTML; tools come from `RAIL_TOOLS`.
- [ ] No horizontal scroll at 1440 / 1024 / 390; no console errors.

---

## 10. Verification Checklist (Before Any Page Ships)
- [ ] Uses `tokens.css`, `ui-components.css`, and `layout.css` with zero hardcoded hex colors.
- [ ] All numbers, prices, `%`, and P&L use `Geist` + `tabular-nums`.
- [ ] All icons come from `icons.js` (Lucide SVG).
- [ ] Works seamlessly at `1440px` (Desktop), `1024px` (Tablet), and `390px` (Mobile).
- [ ] Modals/Auth use the `4px` light blur backdrop.
- [ ] Right-side `TRADE` / `OPTION CHAIN` Sheet overlays cleanly over Watchlist without layout shift.
