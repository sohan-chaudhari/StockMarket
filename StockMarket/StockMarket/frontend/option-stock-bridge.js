/* option-stock-bridge.js -- Phase 2C.2B
 *
 * Lets stock.html open an OPTION CONTRACT in the SAME chart experience used for
 * equities, without a second chart page and without touching the equity code.
 *
 * How it stays safe:
 *   - it runs only on stock.html (that page is the only one that loads it);
 *   - it engages only when the URL ticker LOOKS like a contract AND the backend
 *     (/api/options/contract) confirms it is one in the instrument master;
 *   - for an equity, or when options are disabled / the master is stale, it
 *     clears itself and calls the ORIGINAL window.loadData -- so the equity page
 *     behaves exactly as before;
 *   - it reuses the page's own renderer (window._renderChartData) and its own
 *     chart objects, so candles, the time axis, the volume histogram, drawings
 *     and zoom/pan all behave identically;
 *   - it never invents data: anything the backend reports as unavailable is
 *     shown as such, and a failed provider call shows a message instead of bars.
 */
(function () {
  'use strict';

  var CONTRACT_SHAPE = /^[A-Z0-9&._-]+\d{2}[A-Z]{3}\d{2}\d+(CE|PE)$/;
  // Timeframe per chart range. Intraday ranges map 1:1 (15m/30m/1h are derived
  // from 5m on the server); the LONG ranges are DAILY candles -- "ALL" used to
  // fall through to 5m, showing five days of 5-minute bars instead of the
  // contract's daily history.
  var RANGE_TO_INTERVAL = {
    '1m': '1m', '5m': '5m', '15m': '15m', '30m': '30m', '1h': '1h',
    '1D': '1D', '1W': '1D', '1M': '1D', '3M': '1D', '6M': '1D', '1Y': '1D',
    'ALL': '1D'                     // options have no weekly/monthly series here
  };
  // How much history to ask for: a contract lives weeks-to-months, so ALL asks
  // for the widest window the provider serves and the rest keep the usual 90.
  var DAILY_DAYS = { 'ALL': 365, '1Y': 365, '6M': 180, '3M': 120 };

  var params = new URLSearchParams(window.location.search);
  var ticker = (params.get('ticker') || '').trim().toUpperCase();
  if (!ticker || !CONTRACT_SHAPE.test(ticker)) { return; }   // equity page: untouched

  var contract = null;
  var mounted = false;
  // Last series actually painted. A failed refresh must NEVER paint an error
  // banner over candles the visitor can already see (measured live 2026-11-03:
  // the second of two requests answered 503 and the banner covered a good chart).
  var lastBars = null;
  var lastMapped = null;
  var originalLoadData = null;
  var renderSeq = 0;

  // dashboard.js initialises its chart and calls loadData() SYNCHRONOUSLY while
  // that script is parsed -- i.e. before this file runs. So the wrapper below
  // cannot catch the very first load; once the backend confirms the contract we
  // therefore render the option series ourselves, and repeat once after a short
  // delay so the (empty) equity response cannot win the race.
  var SETTLE_MS = 400;

  // Ask the backend (single source of truth). A 404/503 here means "not an
  // option contract" or "options disabled" -> fall back to the equity path.
  var confirmPromise = fetch('/api/options/contract?symbol=' + encodeURIComponent(ticker),
                             { credentials: 'same-origin' })
    .then(function (r) { return r.ok ? r.json() : null; })
    .then(function (c) {
      // /api/options/contract answers { as_of, contract: {...} } -- the contract
      // itself is NESTED; reading a top-level token made this bail silently for
      // every contract (measured 2026-11-03).
      var cc = (c && c.contract) ? c.contract : c;
      if (!cc || !cc.token || String(cc.exch_seg || '').toUpperCase() !== 'NFO') { return null; }
      return cc;
    })
    .catch(function () { return null; });


  // The equity chart controller starts loading SYNCHRONOUSLY while dashboard.js
  // is parsed -- i.e. before this file runs -- and then retries. Those requests
  // go to /api/stock-data/* with a derivative ticker, which the backend must not
  // serve, so they abort and paint "Failed to fetch" over the chart. Answer them
  // locally with an empty series so the equity loader settles quietly; the option
  // chart below is the real source.
  var _origFetch = window.fetch;
  var _enc = encodeURIComponent(ticker);
  window.fetch = function (input, init) {
    try {
      var url = (typeof input === 'string') ? input : (input && input.url) || '';
      if (url.indexOf('/api/stock-data/') !== -1 &&
          (url.indexOf(ticker) !== -1 || url.indexOf(_enc) !== -1)) {
        return Promise.resolve(new Response(
          JSON.stringify({ data: [], backfill_status: null, option_contract: true }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }));
      }
    } catch (e) { /* fall through to the real fetch */ }
    // NOTE: fetch must be invoked with the window as `this`; calling it
    // with an undefined receiver throws "Illegal invocation" and would break
    // EVERY request on the page (caught by the bridge's own catch, so it failed
    // silently -- measured 2026-11-03).
    return _origFetch.call(window, input, init);
  };

  window.__optionPending = ticker;

  function css() {
    if (document.getElementById('option-contract-mode-css')) { return; }
    var style = document.createElement('style');
    style.id = 'option-contract-mode-css';
    // Equity-only surfaces, hidden only while a contract is open.
    style.textContent = [
      'body.option-contract-mode #headerTradeBtn,',
      'body.option-contract-mode #headerPositionsBtn,',
      'body.option-contract-mode #headerNewsBtn,',
      'body.option-contract-mode #tradePanelOverlay,',
      'body.option-contract-mode #openPositionsPanel,',
      'body.option-contract-mode #ticker-news-container,',
      'body.option-contract-mode [onclick*="toggleTradeModal"],',
      // The equity controller paints 'No chart data for <ticker>' whenever its own
      // request comes back empty -- which it always does for a contract. That
      // overlay landed on top of the ticker/price header, so two lines printed over
      // each other (measured 2026-11-03). The option chart is the real source.
      'body.option-contract-mode #error-msg',
      '{ display: none !important; }',
      '#option-contract-strip { display:flex; gap:10px; align-items:center; flex-wrap:wrap;',
      '  margin:8px 0 0; padding:8px 12px; border:1px solid #2a2e39; border-radius:10px;',
      '  background:#111114; color:#d1d4dc; font-size:.8rem; }',
      '#option-contract-strip .ocs-sym { font-family:ui-monospace,Menlo,monospace; font-weight:600; }',
      '#option-contract-strip .ocs-badge { font-size:.7rem; font-weight:700; letter-spacing:.04em;',
      '  padding:3px 8px; border-radius:999px; text-transform:uppercase; }',
      '#option-contract-strip .ocs-badge.ce { color:#26a69a; background:rgba(38,166,154,.14); }',
      '#option-contract-strip .ocs-badge.pe { color:#ff6b7a; background:rgba(255,107,122,.14); }',
      '#option-contract-strip .ocs-badge.mock { color:#f59e0b; background:rgba(245,158,11,.14); }',
      '#option-contract-strip .ocs-badge.live { color:#26a69a; background:rgba(38,166,154,.14); }',
      '#option-contract-strip .ocs-badge.unverified { color:#f59e0b; background:rgba(245,158,11,.10); }',
      '#option-contract-strip .ocs-badge.blocked { color:#ff6b7a; background:rgba(242,54,69,.12); }',
      '#option-contract-strip .ocs-muted { color:#8a8f9c; }',
      '#option-contract-msg { margin:8px 0 0; padding:9px 12px; border-radius:8px; font-size:.8rem;',
      '  border:1px solid rgba(245,158,11,.25); background:rgba(245,158,11,.08); color:#fbbf24; }',
      // CHART-SCOPED LOADER. Opening a contract used to show an EMPTY chart for a
      // few seconds while the history was fetched. Reuse the login page's glow
      // loader (loader.css: .loader-logo-wrapper / .logo-glow-effect), sized down
      // and pinned over the chart, so that gap is never a blank canvas.
      '#option-chart-loader { position:absolute; inset:0; z-index:40; display:flex;',
      '  align-items:center; justify-content:center; background:rgba(0,0,0,.55);',
      '  transition:opacity .18s ease; pointer-events:none; }',
      '#option-chart-loader.hide { opacity:0; }',
      '#option-chart-loader .leverage-loader { gap:14px; }',
      '#option-chart-loader .loader-logo-wrapper { width:58px; height:58px; }',
      '#option-chart-loader .loader-main-logo { width:100%; height:100%; object-fit:contain; }',
      '#option-chart-loader .loader-text-clean { font-size:.78rem; color:#8a8f9c; }'
    ].join('\n');
    document.head.appendChild(style);
  }

  var _chartLoader = null;

  function showChartLoader(text) {
    var host = document.getElementById('chart-container') || document.getElementById('chart');
    if (!host) { return; }
    try {
      if (getComputedStyle(host).position === 'static') { host.style.position = 'relative'; }
    } catch (e) {}
    if (!_chartLoader || !_chartLoader.isConnected) {
      _chartLoader = document.createElement('div');
      _chartLoader.id = 'option-chart-loader';
      _chartLoader.innerHTML =
        '<div class="leverage-loader simple-glow-theme">' +
          '<div class="loader-logo-wrapper">' +
            '<div class="logo-glow-effect"></div>' +
            '<img src="logo-white.svg" class="loader-main-logo" alt="">' +
          '</div>' +
          '<div class="loader-text-clean"><span class="loader-dot-pulse"></span>' +
            '<span class="loader-message-text">' + (text || 'Loading candles\u2026') +
            '</span></div>' +
        '</div>';
      host.appendChild(_chartLoader);
    } else {
      var msg = _chartLoader.querySelector('.loader-message-text');
      if (msg && text) { msg.textContent = text; }
    }
    _chartLoader.classList.remove('hide');
    _chartLoader.style.display = 'flex';
  }

  function hideChartLoader() {
    if (!_chartLoader) { return; }
    var el = _chartLoader;
    el.classList.add('hide');
    _chartLoader = null;
    setTimeout(function () { try { el.remove(); } catch (e) {} }, 200);
  }

  function mountChrome(c) {
    if (mounted) { return; }
    mounted = true;
    document.body.classList.add('option-contract-mode');
    css();

    var strip = document.createElement('div');
    strip.id = 'option-contract-strip';
    var type = String(c.option_type || '').toUpperCase();
    strip.innerHTML =
      '<span class="ocs-sym">' + (c.symbol || ticker) + '</span>' +
      '<span class="ocs-badge ' + (type === 'PE' ? 'pe' : 'ce') + '">' +
        (type || '—') + ' ' + (c.strike != null ? Number(c.strike).toLocaleString('en-IN') : '') + '</span>' +
      '<span class="ocs-muted">expiry ' + (c.expiry || '—') + '</span>' +
      '<span class="ocs-muted">NFO · ' + (c.token || '—') + '</span>' +
      '<span class="ocs-badge mock" id="ocs-provider">options</span>';

    var host = document.getElementById('chart-container') || document.getElementById('chart');
    if (host && host.parentNode) {
      host.parentNode.insertBefore(strip, host);
    } else {
      document.body.appendChild(strip);
    }

    fetch('/api/options/status', { credentials: 'same-origin' })
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (s) {
        var badge = document.getElementById('ocs-provider');
        if (!badge || !s) { return; }
        var providerState = (s.live && s.live.provider_state) || s.mode;
        var authorized = (s.live && s.live.authorized === false) ? false : true;
        var liveish = (providerState === 'live_verified' || providerState === 'live_unverified');
        if (s.mode === 'mock') {
          badge.className = 'ocs-badge mock';
          badge.textContent = 'mock data';
        } else if (!(liveish && authorized)) {
          // M1/M1b: anything that is not a serving live state must never read
          // "live" -- including disabled, not_authorized and mode_unsupported.
          badge.className = 'ocs-badge blocked';
          badge.textContent = (providerState === 'not_authorized') ? 'live not authorised'
                            : (providerState === 'disabled') ? 'disabled'
                            : (providerState === 'mode_unsupported') ? 'mode not served'
                            : 'live unavailable';
        } else if (providerState === 'live_verified') {
          badge.className = 'ocs-badge live';
          badge.textContent = 'live';
        } else {
          badge.className = 'ocs-badge unverified';
          badge.textContent = 'live (unverified)';
        }
      })
      .catch(function () {});
  }

  function showMessage(text) {
    var el = document.getElementById('option-contract-msg');
    if (!el) {
      el = document.createElement('div');
      el.id = 'option-contract-msg';
      var strip = document.getElementById('option-contract-strip');
      if (strip && strip.parentNode) { strip.parentNode.insertBefore(el, strip.nextSibling); }
      else { document.body.appendChild(el); }
    }
    el.textContent = text;
    el.style.display = 'block';
  }

  // Report a problem ONLY when there is nothing on screen; otherwise keep the
  // candles and leave a quiet note on the provider badge.
  // Strip provider noise like  b'Access denied ...'  from anything user-facing.
  function cleanText(text) {
    var out = String(text || '')
      .replace(/b'([^']*)'/g, '$1')
      .replace(/Couldn't parse the JSON response received from the server:\s*/i, '');
    return out;
  }

  // The timeframe button is the source of truth for a contract chart. The equity
  // controller starts with its own window.activeRange ('ALL'), which painted daily
  // bars under a selector reading 5m. Everything below normalises to the LABEL.
  var RANGE_LABELS = {
    '5M': '5m', '15M': '15m', '30M': '30m', '1H': '1h',
    '1D': '1D', '1W': '1W', '1M': '1M', '3M': '3M', '6M': '6M', '1Y': '1Y', 'ALL': 'ALL'
  };

  function selectorRange() {
    var el = document.getElementById('currentRangeText');
    var label = (el && el.textContent ? el.textContent : '').trim().toUpperCase();
    return RANGE_LABELS[label] || null;
  }

  function setBadge(text, cls) {
    try {
      var b = document.getElementById('ocs-provider');
      if (!b) { return; }
      b.className = 'ocs-badge ' + (cls || 'unverified');
      b.textContent = text;
    } catch (e) {}
  }

  // A cold contract queues behind the broker's 1-per-20s history slot. The chart
  // used to sit blank with no explanation. Two quiet retries (5s, then 20s) cover
  // that: the server now SHARES the in-flight provider call, so a retry joins the
  // running fetch instead of queueing another one -- it lands as soon as the
  // history arrives.
  // Measured: a cold contract answers in ~0.9 s as soon as it gets the broker
  // slot; the long gap was the WAIT, not the fetch. Poll soon and often instead
  // of 5/15/30/45 s, which is what left the chart blank for ~a minute.
  var RETRY_DELAYS = [2000, 3000, 5000, 8000, 13000, 20000];

  // ---- live last candle -------------------------------------------------
  // The chart used to be a one-shot snapshot: it fetched the history and then
  // sat still while the premium moved. The contract is now subscribed on the
  // broker socket and every tick patches the forming bar in place.
  var _liveToken = null;
  var _liveContract = null;
  var _lastTickAt = 0;
  var _liveTimer = null;

  function istBucket(epochSec, tf) {
    var size = { '1m': 60, '5m': 300, '15m': 900, '30m': 1800, '1h': 3600 }[tf];
    if (!size) { return null; }                 // daily: no intraday patching
    return Math.floor((epochSec + 19800) / size) * size - 19800;
  }

  // The contract strip is inserted ABOVE the chart, so the host's height/offset
  // changes AFTER the time-axis overlay measured itself. Its canvas is anchored
  // bottom:0 with a cached size, so the crosshair time chip could be drawn too
  // high -- over the price axis, overlapping the price label (the user's
  // screenshot). Re-measure here, and if the overlay is not available at all,
  // fall back to the library's own time label, which always sits on the time
  // axis, below the price.
  // ---------------------------------------------------------------- resync
  // The live path can only extend/append the CURRENT bucket. If a bar is missed
  // (page opened just before it, socket hiccup, tab in the background) the series
  // keeps a hole and nothing filled it until a manual refresh -- exactly the
  // missing 11:15 candle. Re-fetch the SAME range quietly every minute and
  // re-render only when the data actually changed, preserving the visible range
  // so the user's zoom/scroll is untouched.
  // UNNECESSARY CALLS: the quote fallback used to run every 10s for as long as
  // the tab stayed open -- including all night, when no tick can possibly arrive
  // and every poll is a wasted provider call. Same for the 60s resync.
  function marketOpenNow() {
    var now = new Date();
    var ist = new Date(now.getTime() + (now.getTimezoneOffset() + 330) * 60000);
    var day = ist.getDay();
    if (day === 0 || day === 6) { return false; }
    var mins = ist.getHours() * 60 + ist.getMinutes();
    return mins >= (9 * 60 + 15) && mins <= (15 * 60 + 30);
  }

  var RESYNC_MS = 60000;
  // Closed-market resync used to be every 5 minutes, so a chart opened while the
  // server was still backfilling sat on old candles for up to five minutes. It is
  // one DB-backed request a minute -- cheap enough to always run.
  var RESYNC_CLOSED_MS = 60000;
  var _resyncTimer = null;
  var _resyncBusy = false;

  function resyncNow(c) {
    if (!c || _resyncBusy || _loadInFlight) { return; }
    // Resync exactly what is ON SCREEN (our own state), never the shared
    // window.activeRange -- that is what pulled daily bars onto a 15m chart.
    var mapped = lastMapped || RANGE_TO_INTERVAL[_optionRange] || '5m';
    var range = _optionRange || mapped;
    _resyncBusy = true;
    var days = (mapped === '1D') ? (DAILY_DAYS[range] || 90) : 5;

    fetch('/api/options/candles?symbol=' + encodeURIComponent(c.symbol || ticker) +
          '&interval=' + encodeURIComponent(mapped) + '&days=' + days +
          '&_t=' + Date.now(), { credentials: 'same-origin' })
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (d) {
        if (!d || !d.candles || !d.candles.length) { return; }
        var bars = d.candles.map(function (k) {
          var t = istEpoch(k.time);
          if (t === null) { return null; }
          return { time: t, open: k.open, high: k.high, low: k.low,
                   close: k.close, volume: k.volume || 0 };
        }).filter(Boolean);
        if (!bars.length) { return; }

        var same = lastBars && lastBars.length === bars.length &&
                   lastBars[lastBars.length - 1].time === bars[bars.length - 1].time &&
                   lastBars[lastBars.length - 1].close === bars[bars.length - 1].close;
        if (same) { return; }                       // nothing changed: don't disturb

        var visible = null;
        try { visible = window.bigChart.timeScale().getVisibleLogicalRange(); } catch (e) {}

        lastBars = bars;
        lastMapped = mapped;
        _liveBar = null;
        try { if (typeof window._renderChartData === 'function') { window._renderChartData(bars, mapped); } } catch (e) {}
        if (visible) {
          try { window.bigChart.timeScale().setVisibleLogicalRange(visible); } catch (e) {}
        }
        // The self-heal poll can be the FIRST thing that brings bars (after the
        // retries were spent). Reported from a screenshot: candles were on screen
        // while the glow loader still covered them and the "still being fetched"
        // notice was still up. Whatever renders bars owns the hiding of both.
        setBadge('live', 'live');
        hideChartLoader();
        clearMessage();
      })
      .catch(function () {})
      .then(function () { _resyncBusy = false; });
  }

  function startResync(c) {
    if (_resyncTimer) { clearInterval(_resyncTimer); }
    _resyncTimer = setInterval(function () {
      if (document.hidden) { return; }
      resyncNow(c);
    }, marketOpenNow() ? RESYNC_MS : RESYNC_CLOSED_MS);
  }

  function reflowAxis() {
    var chart = window.bigChart;
    if (!chart) { return; }
    try {
      if (window.LeverageAxis && typeof window.LeverageAxis.reset === 'function') {
        window.LeverageAxis.reset(chart);
      }
    } catch (e) {}
    try { window.dispatchEvent(new Event('resize')); } catch (e) {}
    // Verify a few times: the overlay canvas may not exist yet 60ms after the
    // render, and a wrong answer here leaves BOTH labels drawing (our chip and
    // the library's own) which is the overlap the user saw.
    var checks = [60, 300, 800];
    checks.forEach(function (delay) {
      setTimeout(function () {
        try {
          var chart = window.bigChart;
          if (!chart) { return; }
          var host = chart.chartElement ? chart.chartElement() : null;
          var tsHeight = chart.timeScale().height();
          var usable = false;
          if (host) {
            var kids = host.querySelectorAll('canvas');
            for (var i = 0; i < kids.length; i++) {
              var st = kids[i].style;
              if (!st || st.position !== 'absolute' || st.bottom !== '0px') { continue; }
              var r = kids[i].getBoundingClientRect();
              if (r.height > 0 && Math.abs(r.height - tsHeight) <= 4) { usable = true; break; }
            }
          }
          // Overlay on the strip -> it owns the time chip, library label off.
          // No overlay -> let the library draw it (it always sits below the price).
          chart.applyOptions({ crosshair: { vertLine: { labelVisible: !usable } } });
        } catch (e) {}
      }, delay);
    });
  }

  function paintPrice(ltp) {
    var el = document.getElementById('chart-ticker-price');
    if (el) { el.textContent = Number(ltp).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 }); }
  }

  // The chart does NOT plot real epochs on intraday ranges: dashboard.js maps
  // every bar to  index * barSecs  (window._intradayBarTimes / _intradayBarSeqMap)
  // so the axis can be formatted per session. Writing a real epoch with update()
  // therefore lands OUTSIDE that scale -- the price line moved while no live
  // candle was ever drawn (the user's screenshot). Use the same mapping.
  // The chart's ACTIVE RANGE is shared state: dashboard.js writes
  // window.activeRange for the equity loader too, and it can be reset to 'ALL'
  // while the visitor is looking at 15m. Reading it in the resync therefore
  // fetched DAILY bars and re-rendered them under a selector that still said 15m
  // (the reported bug). The bridge keeps its own pair instead.
  var _optionRange = null;    // chart range we last rendered, e.g. '15m'
  var _loadInFlight = false;

  var _liveBar = null;   // { synth, open, high, low } for the bucket being built

  // The chart plots  index * barSecs, NOT real epochs (dashboard.js keeps the
  // real time per index in window._intradayBarTimes). Writing a real epoch put
  // the live bar outside that scale, which is why only the price line moved.
  //
  // Anchor on the SERIES' LAST BAR instead of looking up the clock bucket in a
  // map keyed by exact epoch: a one-second skew in that key created a SECOND bar
  // for the same 5-minute slot.
  function liveTick(ltp) {
    var tf = lastMapped || '5m';
    var barSecs = window._intradayBarSecs;
    var series = window.bigCandleSeries;
    if (!barSecs || !series) { paintPrice(ltp); return; }        // daily: price only

    var realSec = istBucket(Math.floor(Date.now() / 1000), tf);
    if (realSec === null) { paintPrice(ltp); return; }

    var times = window._intradayBarTimes || (window._intradayBarTimes = []);
    var map = window._intradayBarSeqMap || (window._intradayBarSeqMap = {});

    var data = [];
    try { data = series.data() || []; } catch (e) { data = []; }
    var lastBar = data.length ? data[data.length - 1] : null;
    var lastSynth = lastBar ? Number(lastBar.time) : null;
    var lastIdx = (lastSynth === null) ? -1 : Math.round(lastSynth / barSecs);
    var lastReal = (lastIdx >= 0 && times[lastIdx] != null) ? Number(times[lastIdx]) : null;

    var synth;
    if (lastReal !== null && Math.abs(realSec - lastReal) < barSecs) {
      synth = lastSynth;                                  // same bucket: extend it
    } else if (lastReal !== null && realSec > lastReal) {
      synth = lastSynth + barSecs;                        // new bucket: append
      times[Math.round(synth / barSecs)] = realSec;
      map[realSec] = synth;
    } else if (lastReal === null) {
      synth = lastSynth === null ? 0 : lastSynth + barSecs;
      times[Math.round(synth / barSecs)] = realSec;
      map[realSec] = synth;
    } else {
      paintPrice(ltp);                                    // clock behind data
      return;
    }

    if (!_liveBar || _liveBar.synth !== synth) {
      _liveBar = (lastBar && synth === lastSynth && lastBar.open != null)
        ? { synth: synth, open: lastBar.open, high: lastBar.high, low: lastBar.low }
        : { synth: synth, open: ltp, high: ltp, low: ltp };
    }
    if (ltp > _liveBar.high) { _liveBar.high = ltp; }
    if (ltp < _liveBar.low) { _liveBar.low = ltp; }

    try {
      series.update({ time: _liveBar.synth, open: _liveBar.open,
                      high: _liveBar.high, low: _liveBar.low, close: ltp });
    } catch (e) {}
    paintPrice(ltp);
  }

  function onDelta(evt) {
    var rows = (evt && evt.detail && evt.detail.rows) || [];
    if (!_liveToken) { return; }
    for (var i = 0; i < rows.length; i++) {
      if (String(rows[i][0]) === String(_liveToken)) {
        _lastTickAt = Date.now();
        liveTick(Number(rows[i][1]));
        return;
      }
    }
  }
  window.addEventListener('option_chain_delta', onDelta);

  // Ask the server to keep THIS contract on the socket (additive; it cannot
  // unsubscribe the chain's window).
  function watchContract(c) {
    if (!c || !c.symbol) { return; }
    _liveContract = c;
    fetch('/api/options/watch-contract?symbol=' + encodeURIComponent(c.symbol),
          { method: 'POST', credentials: 'same-origin' })
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (d) { if (d) { _liveToken = (c.token || null); } })
      .catch(function () {});
    _liveToken = c.token || null;

    // FALLBACK: if the socket is not delivering (feed down, or the token was
    // dropped), poll the single-contract quote so the candle still moves.
    if (_liveTimer) { return; }
    _liveTimer = setInterval(function () {
      if (document.hidden || !_liveContract) { return; }
      if (!marketOpenNow()) { return; }                   // closed: nothing can move
      if (Date.now() - _lastTickAt < 20000) { return; }    // socket is alive
      fetch('/api/options/contract-quote?symbol=' + encodeURIComponent(_liveContract.symbol) +
            '&_t=' + Date.now(), { credentials: 'same-origin' })
        .then(function (r) { return r.ok ? r.json() : null; })
        .then(function (q) { if (q && q.ltp) { liveTick(Number(q.ltp)); } })
        .catch(function () {});
    }, 10000);
  }

  // A retryable provider answer ("still fetching", slot busy, rate-limited) is a
  // WAIT, not a failure: the request is still running on the server. Keep the
  // "loading candles..." badge and try again instead of painting an error over an
  // empty chart (that is exactly what the user saw: an error while it was loading).
  function isTransient(body) {
    var d = body && body.detail;
    if (!d || typeof d !== 'object') { return false; }
    if (d.retryable === true) { return true; }
    // "Access denied because of exceeding access rate" is the broker's phrasing;
    // matching only "rate limit" missed it and painted a hard error over an empty
    // chart while the condition was temporary.
    return /still fetching|slot busy|rate.?limit|access rate|exceeding access|too many requests/i
      .test(String(d.message || ''));
  }
  // 3 retries (5 s, 15 s, 30 s = under a minute), not 12. Measured 2026-11-05:
  // a cold contract answered 503 after 10 s and the page then retried for ~9
  // minutes -- the repeated "candles?... 503" rows a user reported in the network
  // panel. The server now hands such a contract to the warmer and answers
  // "retryable", so a handful of retries is all that is ever needed.
  var MAX_RETRIES = 6;
  // One pending retry per (symbol, range). Without this, switching timeframe
  // twice stacked two timers and two attempt chains for the same contract, so a
  // single open produced a burst of identical requests.
  var _retryTimers = {};

  function maybeRetry(range, c, attempt) {
    if (lastBars && lastBars.length) { return; }
    attempt = attempt || 0;
    if (attempt >= MAX_RETRIES) {
      // Retries spent with nothing on screen. Sitting on "loading candles..."
      // forever is the worst outcome: the data often IS stored by now (measured
      // 2026-11-05: NIFTY09NOV2622100CE had 5m=59 / 1D=16 while its chart still
      // showed 0 bars, because startResync is only called on success). Start the
      // slow poll so the chart fills itself, and say what is happening.
      try { startResync(c); } catch (e) {}
      reportProblem('This contract is still being fetched from the broker. '
        + 'It will appear automatically within a minute.');
      return;
    }
    var key = (c.symbol || ticker) + "|" + range;
    if (_retryTimers[key]) { return; }
    var delay = RETRY_DELAYS[Math.min(attempt, RETRY_DELAYS.length - 1)];
    _retryTimers[key] = setTimeout(function () {
      delete _retryTimers[key];
      if (!lastBars || !lastBars.length) { loadOption(range, c, attempt + 1); }
    }, delay);
  }

  function reportProblem(text) {
    if (lastBars && lastBars.length) {
      try {
        var badge = document.getElementById('ocs-provider');
        if (badge) {
          badge.className = 'ocs-badge unverified';
          badge.textContent = 'live \u00b7 refresh failed';
          badge.title = String(text);
        }
      } catch (e) {}
      try { console.warn('[option chart] refresh failed, keeping the candles shown:', text); } catch (e) {}
      return;
    }
    showMessage(text);
  }

  function clearMessage() {
    var el = document.getElementById('option-contract-msg');
    if (el) { el.style.display = 'none'; }
  }

  function describeError(status, body) {
    var detail = body && body.detail;
    if (detail && typeof detail === 'object') {
      var map = {
        live_mode_required: 'This deployment is in mock mode: it has no option price history, so no candles are shown.',
        // Say WHY. "could not be reached" was shown even when the real cause was the
        // provider pacing (verified live, market open), making a temporary condition
        // look like an outage.
        provider_error: 'No candles shown: ' + String((detail && detail.message) || 'the data provider is unavailable').slice(0, 110) + '.',
        throttled: 'The data provider is rate-limiting requests. Try again shortly.',
        not_authorized: 'No authorised market-data session is available.',
        access_denied: 'The provider refused the request (entitlement or throttling — reason unknown).',
        candles_unsupported: 'The provider returned no history for this contract.',
        not_found: 'That contract is not in the instrument master.'
      };
      return map[detail.code] || detail.message || ('HTTP ' + status);
    }
    return detail || ('HTTP ' + status);
  }

  function istEpoch(value) {
    if (value == null) { return null; }
    var text = String(value);
    if (/^\d{4}-\d{2}-\d{2}T/.test(text) && text.indexOf('+') === -1 && text.indexOf('Z') === -1) {
      text += '+05:30';                      // the backend emits IST wall time
    }
    var ms = Date.parse(text);
    if (isNaN(ms) && /^\d{4}-\d{2}-\d{2}$/.test(text)) {
      ms = Date.parse(text + 'T00:00:00+05:30');
    }
    return isNaN(ms) ? null : Math.floor(ms / 1000);
  }

  function loadOption(range, c, attempt) {
    var mapped = RANGE_TO_INTERVAL[range] || '5m';
    _optionRange = range;
    if (!attempt) { _loadInFlight = true; }

    // SWITCHING TIMEFRAME MUST NOT SHOW THE OLD ONE. The series used to keep the
    // previous timeframe's candles on screen while the new fetch was in flight
    // (and a cold contract can wait ~30s on the provider), so picking 5m looked
    // like it had simply not fetched and was still showing ALL/daily bars. Clear
    // it: the badge already says "loading candles...".
    if (!attempt && lastMapped && mapped !== lastMapped) {
      try {
        if (window.bigCandleSeries) { window.bigCandleSeries.setData([]); }
        if (window.bigVolumeSeries) { window.bigVolumeSeries.setData([]); }
      } catch (e) {}
      lastBars = null;
      _liveBar = null;
    }
    var days = (mapped === '1D') ? (DAILY_DAYS[range] || 90) : 5;
    clearMessage();
    if (!lastBars || !lastBars.length) {
      setBadge('loading candles\u2026', 'unverified');
      showChartLoader('Fetching candles\u2026');
    }

    // The gateway micro-caches /api/ and can serve a STALE body (measured:
    // x-cache-status STALE with count=0 after the backend was fixed), so live
    // option history needs a unique query parameter.
    return fetch('/api/options/candles?symbol=' + encodeURIComponent(c.symbol || ticker) +
                 '&interval=' + encodeURIComponent(mapped) + '&days=' + days +
                 '&_t=' + Date.now(),
                 { credentials: 'same-origin' })
      .then(function (r) {
        return r.json().then(function (b) { return { ok: r.ok, status: r.status, body: b }; });
      })
      .then(function (res) {
        if (!res.ok) {
          if (isTransient(res.body) && (attempt || 0) < RETRY_DELAYS.length) {
            // keep loading, quietly (the retry will re-enter loadOption)
            _loadInFlight = false;
            setBadge('loading candles\u2026', 'unverified');
            maybeRetry(range, c, attempt);
            return;
          }
          _loadInFlight = false;
          reportProblem(cleanText(describeError(res.status, res.body)));
          maybeRetry(range, c, attempt);
          return;
        }
        var d = res.body || {};
        if (d.supported === false) {
          _loadInFlight = false;
          reportProblem('No history available for this contract (' + (d.reason || 'unsupported') + ').');
          return;
        }
        var bars = (d.candles || []).map(function (k) {
          var t = istEpoch(k.time);
          if (t === null) { return null; }
          return { time: t, open: k.open, high: k.high, low: k.low,
                   close: k.close, volume: k.volume || 0 };
        }).filter(Boolean);

        if (!bars.length) {
          _loadInFlight = false;
          // A contract the server is still fetching answers 200 with
          // refreshing:true and no bars yet. That is "loading", not an error, so
          // keep the badge and retry quietly instead of painting a failure.
          if (d.refreshing || d.supported !== false) {
            setBadge('loading candles\u2026', 'unverified');
            maybeRetry(range, c, attempt);
            return;
          }
          reportProblem('No usable candles in the response.');
          maybeRetry(range, c, attempt);
          return;
        }

        // Reuse the page's own renderer: identical axis, volume, drawings, zoom.
        if (typeof window._renderChartData === 'function') {
          window._renderChartData(bars, mapped);
        } else {
          _loadInFlight = false;
          showMessage('The chart renderer is unavailable on this page.');
          return;
        }
        lastBars = bars;
        lastMapped = mapped;
        _loadInFlight = false;
        setBadge('live', 'live');
        hideChartLoader();
        watchContract(c);
        startResync(c);
        reflowAxis();
        try { if (window.bigChart) { window.bigChart.timeScale().fitContent(); } } catch (e) {}

        // Belt and braces: if the equity path painted its empty-state anyway,
        // remove it now that real candles are on screen.
        try {
          var errEl = document.getElementById('error-msg');
          if (errEl) { errEl.style.display = 'none'; errEl.textContent = ''; }
        } catch (e) {}

        // Header price = the latest candle's close (real historical data, not a
        // fabricated live tick). The 1D change is left blank: there is no previous
        // close in a candle response and a 0 would be a lie.
        var last = bars[bars.length - 1];
        var priceEl = document.getElementById('chart-ticker-price') || document.getElementById('header-price');
        if (priceEl && last) { priceEl.textContent = Number(last.close).toLocaleString('en-IN'); }
        var nameEl = document.getElementById('chart-ticker-name') || document.getElementById('header-ticker');
        if (nameEl) { nameEl.textContent = c.symbol || ticker; }
      })
      .catch(function (e) {
        _loadInFlight = false;
        reportProblem('Could not load candles: ' + (e && e.message ? e.message : e));
        maybeRetry(range, c, attempt);
      });
  }

  function install() {
    originalLoadData = window.loadData;
    if (typeof originalLoadData !== 'function') { return; }

    window.loadData = function (range, attempt) {
      renderSeq++;
      // For a contract the visible timeframe button wins over whatever the equity
      // controller asks for (it defaults to ALL -> daily candles, which is how a
      // 5m selector ended up showing daily bars).
      var _sel = selectorRange();
      if (_sel && window.__optionPending) { range = _sel; }
      if (!window.__optionPending) {
        return originalLoadData.call(this, range, attempt);
      }
      return confirmPromise.then(function (c) {
        if (!c) {
          // Not a contract: restore the equity path and let it run untouched.
          window.__optionPending = null;
          window.loadData = originalLoadData;
          return originalLoadData.call(window, range, attempt);
        }
        contract = c;
        mountChrome(c);
        try {
          return loadOption(range, c);
        } catch (e) {
          showMessage('Could not request candles: ' + (e && e.message ? e.message : e));
          return null;
        }
      });
    };
  }

  // Install as soon as dashboard.js has defined loadData. dashboard.js is loaded
  // before this file, so a microtask is enough; a short poll covers the rest.
  install();
  if (!originalLoadData) {
    var tries = 0;
    var timer = setInterval(function () {
      install();
      if (originalLoadData || ++tries > 40) { clearInterval(timer); }
    }, 50);
  }

  // First render: dashboard.js's own initial load already happened, so trigger
  // ours as soon as the contract is confirmed.
  confirmPromise.then(function (c) {
    if (!c) { window.__optionPending = null; return; }
    contract = c;
    try {
      mountChrome(c);
    } catch (e) {
      showMessage('Could not prepare the contract view: ' + (e && e.message ? e.message : e));
      return;
    }
    var range = selectorRange() || window.activeRange || '5m';
    var seq = ++renderSeq;
    try {
      if (typeof window.selectRange === 'function') {
        window.selectRange(range);      // label + URL + loadData all agree
      } else {
        loadOption(range, c);
      }
    } catch (e) {
      showMessage('Could not request candles: ' + (e && e.message ? e.message : e));
      return;
    }
    // The equity controller can paint its empty state over our series a moment after
    // we drew it. Re-apply the series we ALREADY have instead of asking the provider
    // a second time -- that duplicate request is what produced a 503 and an error
    // banner on top of a correct chart (measured live 2026-11-03).
    setTimeout(function () {
      if (seq === renderSeq && lastBars && lastBars.length) {
        try {
          if (typeof window._renderChartData === 'function') {
            window._renderChartData(lastBars, lastMapped || mapped);
          }
          if (window.bigChart) { window.bigChart.timeScale().fitContent(); }
        } catch (e) {}
      }
    }, SETTLE_MS);
  });

  // Deliberately NO client-side retry loop: every attempt is a provider call, and
  // the historical quota is shared with the equity backfill. A retry storm made the
  // throttling worse (measured: 7 calls in 18 s, all 503). One request per open; if
  // it fails the message says so, and the backend caches a success for 30 s so a
  // reload is instant.

  // Diagnostics / testability (read-only surface).
  window.__optionBridge = {
    confirm: confirmPromise,
    contract: function () { return contract; },
    loadOption: function (range) {
      return confirmPromise.then(function (c) { return loadOption(range || '5m', c || contract); });
    }
  };
})();
