/* ==========================================================
   LEVERAGE — Candle countdown (time left until the current bar closes).
   Shown on the chart's right-hand price axis directly under the last-price tag, like TradingView.

   LEVERAGE_COUNTDOWN.attach({
     chart, series,           // Lightweight Charts chart + the series whose last-price tag we sit under
     host,                    // element the chart was created in (the label is appended inside it)
     bar:     function () -> '1m'|'5m'|'15m'|'30m'|'1h'|'1D'|'1W'|'1M' (also 'D'|'W'|'M')
     price:   function () -> last price shown on the tag (number)
     up:      function () -> true when the last bar is green
     live:    optional function () -> false hides the label (no forming bar)
   }) -> { update(), reposition(), destroy() }

   Bar-close rules (same as the old frontend's dashboard.js countdown, extended to 1D/1W/1M):
     - NSE session 09:15-15:30 IST, Mon-Fri. Intraday bars are aligned to 09:15, so a 1h bar runs
       09:15-10:15 ... 14:15-15:15 and the last one is cut at 15:30.
     - 1D closes at 15:30 today, 1W at 15:30 on the last weekday of the week, 1M at 15:30 on the last
       weekday of the month. (Exchange holidays are not known client-side: the label simply hides
       when the backend says the market is closed.)
   The clock is the server clock (LEVERAGE_DATA.clock.now()); the device clock is only the fallback.
   Updating text once a second never touches the chart; the label is re-positioned (not re-rendered)
   on scroll / zoom / resize / axis drag.
   ========================================================== */
(function (global) {
  var IST_MS = 5.5 * 3600 * 1000;
  var OPEN_S = 9 * 3600 + 15 * 60, CLOSE_S = 15 * 3600 + 30 * 60;
  var STEP_MIN = { '1m': 1, '3m': 3, '5m': 5, '10m': 10, '15m': 15, '30m': 30, '1h': 60, '2h': 120, '4h': 240 };
  var GAP = 1;                                            // px between the last-price tag and the countdown

  function nowMs() {
    var D = global.LEVERAGE_DATA;
    return D && D.clock && D.clock.now ? D.clock.now() : Date.now();
  }
  function marketOpen() {
    var D = global.LEVERAGE_DATA;
    try { return !D || !D.getMarketStatus || !!D.getMarketStatus().open; } catch (e) { return true; }
  }
  function p2(n) { return n < 10 ? '0' + n : '' + n; }

  /* ms until the current bar closes, or null when outside the session. nowUtc = real UTC ms. */
  function msToClose(bar, nowUtc) {
    var ist = new Date(nowUtc + IST_MS);                  // read with getUTC*  = IST wall clock
    var dow = ist.getUTCDay();
    var sod = ist.getUTCHours() * 3600 + ist.getUTCMinutes() * 60 + ist.getUTCSeconds() + ist.getUTCMilliseconds() / 1000;
    if (dow === 0 || dow === 6 || sod < OPEN_S || sod >= CLOSE_S) return null;
    var closeS;
    if (STEP_MIN[bar]) {
      var step = STEP_MIN[bar] * 60;
      closeS = Math.min(OPEN_S + (Math.floor((sod - OPEN_S) / step) + 1) * step, CLOSE_S);
      return (closeS - sod) * 1000;
    }
    var addDays = 0;                                      // days from today to the last weekday of the bar
    if (bar === '1W' || bar === 'W') {
      addDays = 5 - dow;                                  // Friday
    } else if (bar === '1M' || bar === 'M') {
      var y = ist.getUTCFullYear(), m = ist.getUTCMonth();
      var last = new Date(Date.UTC(y, m + 1, 0));         // last calendar day of the month
      var ld = last.getUTCDay();
      var lastWeekday = last.getUTCDate() - (ld === 6 ? 1 : ld === 0 ? 2 : 0);
      addDays = lastWeekday - ist.getUTCDate();
    }                                                     // '1D' / 'D' -> today
    return (addDays * 86400 + CLOSE_S - sod) * 1000;
  }

  function fmt(ms) {
    var s = Math.max(0, Math.floor(ms / 1000));
    var d = Math.floor(s / 86400), h = Math.floor((s % 86400) / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60;
    if (d > 0) return d + 'd ' + p2(h) + 'h';
    if (h > 0) return p2(h) + ':' + p2(m) + ':' + p2(sec);
    return p2(m) + ':' + p2(sec);
  }

  var styled = false;
  function addStyle() {
    if (styled) return; styled = true;
    var st = document.createElement('style');
    st.textContent =
      '.lv-countdown{position:absolute;right:0;z-index:6;display:none;box-sizing:border-box;pointer-events:none;' +
      'text-align:center;white-space:nowrap;overflow:hidden;height:18px;line-height:18px;padding:0 2px;' +
      'font-family:var(--font-mono);font-variant-numeric:tabular-nums;font-size:11px;font-weight:600;' +
      'color:var(--text-primary);background:var(--market-green);border-radius:0 0 3px 3px}' +
      '.lv-countdown.is-down{background:var(--market-red)}';
    document.head.appendChild(st);
  }

  function attach(o) {
    addStyle();
    var host = o.host;
    if (global.getComputedStyle(host).position === 'static') host.style.position = 'relative';
    var el = document.createElement('div');
    el.className = 'lv-countdown';
    el.setAttribute('aria-hidden', 'true');
    host.appendChild(el);

    var timer = null, raf = 0, shown = false, destroyed = false, lastTxt = '', lastUp = null;

    function hide() { if (shown) { el.style.display = 'none'; shown = false; } }

    function reposition() {
      raf = 0;
      if (destroyed || !shown) return;
      var p = o.price();
      var y = (p != null && isFinite(p)) ? o.series.priceToCoordinate(p) : null;
      var h = host.clientHeight, tsH = 0;
      try { tsH = o.chart.timeScale().height(); } catch (e) {}
      if (y == null || y < 0 || y > h - tsH - 18) { el.style.visibility = 'hidden'; return; }   // price tag scrolled off the pane
      var w = 0;
      try { w = o.chart.priceScale('right').width(); } catch (e) {}
      if (w) el.style.width = w + 'px';
      el.style.top = Math.round(y + 10 + GAP) + 'px';      // the native tag is ~20px tall and centred on y
      el.style.visibility = 'visible';
    }
    function schedule() { if (!raf && !destroyed) raf = global.requestAnimationFrame(reposition); }

    function update() {
      if (destroyed) return;
      var left = null;
      if ((!o.live || o.live()) && marketOpen()) left = msToClose(o.bar(), nowMs());
      if (left == null) { hide(); return; }
      var txt = fmt(left), up = !!o.up();
      if (txt !== lastTxt) { el.textContent = txt; lastTxt = txt; }
      if (up !== lastUp) { el.classList.toggle('is-down', !up); lastUp = up; }
      if (!shown) { el.style.display = 'block'; shown = true; }
      schedule();
    }

    timer = setInterval(update, 1000);
    try { o.chart.timeScale().subscribeVisibleLogicalRangeChange(schedule); } catch (e) {}
    try { o.chart.subscribeCrosshairMove(schedule); } catch (e) {}
    ['wheel', 'pointermove', 'pointerup', 'touchmove'].forEach(function (ev) { host.addEventListener(ev, schedule, { passive: true }); });
    global.addEventListener('resize', schedule);
    var ro = global.ResizeObserver ? new global.ResizeObserver(schedule) : null;
    if (ro) ro.observe(host);
    update();

    return {
      update: update, reposition: schedule,
      destroy: function () {
        destroyed = true; clearInterval(timer);
        try { o.chart.timeScale().unsubscribeVisibleLogicalRangeChange(schedule); } catch (e) {}
        try { o.chart.unsubscribeCrosshairMove(schedule); } catch (e) {}
        global.removeEventListener('resize', schedule);
        if (ro) ro.disconnect();
        if (el.parentNode) el.parentNode.removeChild(el);
      }
    };
  }

  global.LEVERAGE_COUNTDOWN = { attach: attach, msToClose: msToClose, format: fmt };
})(window);
