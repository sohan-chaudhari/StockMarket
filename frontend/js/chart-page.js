/* ==========================================================
   LEVERAGE — Chart page glue (hard-coded demo data).
   Builds the Lightweight Chart and publishes it on the globals the
   drawing + indicator engines (js/chart-pro/) expect:
     window.bigChart, bigCandleSeries, _chartCandles, currentTicker
   Mock mode : candles are generated locally (seeded, ends at the instrument's price).
   Live mode : real candles from the backend via LEVERAGE_DATA.getChartCandles(),
               a forming candle driven by the live feed, older daily bars paged in
               when you scroll to the left edge.
   ========================================================== */
(function (global) {
  var D = global.LEVERAGE_DATA, UI = global.LEVERAGE_UI;
  var IST = 5.5 * 3600;   // chart times are IST wall-clock seconds

  var TF = {
    '5m':  { label: '5m',  step: 300,  intraday: true,  sessions: 6 },
    '15m': { label: '15m', step: 900,  intraday: true,  sessions: 15 },
    '30m': { label: '30m', step: 1800, intraday: true,  sessions: 30 },
    '1h':  { label: '1H',  step: 3600, intraday: true,  sessions: 60 },
    '1D':  { label: '1D',  step: 86400, days: 1,  count: 600 },
    '1W':  { label: '1W',  step: 604800, days: 7, count: 160 },
    '1M':  { label: '1M',  step: 2592000, days: 30, count: 72 }
  };

  /* Range presets (like the live frontend's dropdown): daily candles, zoomed to a span */
  var RANGES = { '3M': 63, '6M': 126, '1Y': 252, 'ALL': 0 };
  function baseTf(key) { return RANGES[key] !== undefined ? '1D' : key; }

  function rng(seed) {
    var t = seed >>> 0;
    return function () {
      t += 0x6D2B79F5;
      var r = Math.imul(t ^ (t >>> 15), 1 | t);
      r ^= r + Math.imul(r ^ (r >>> 7), 61 | r);
      return ((r ^ (r >>> 14)) >>> 0) / 4294967296;
    };
  }
  function hash(str) { var h = 2166136261; for (var i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 16777619); } return h >>> 0; }

  /* Trading days ending today (IST), weekdays only. Returns unix-sec midnights (IST wall clock). */
  function tradingDays(n, step) {
    var nowIst = Math.floor(Date.now() / 1000) + IST;
    var day = Math.floor(nowIst / 86400) * 86400;
    var out = [];
    while (out.length < n) {
      var dow = new Date(day * 1000).getUTCDay();
      if (dow !== 0 && dow !== 6) out.push(day);
      day -= 86400;
    }
    return out.reverse();
  }

  function timeSlots(tf) {
    var cfg = TF[tf], slots = [], nowIst = Math.floor(Date.now() / 1000) + IST;
    if (cfg.intraday) {
      var days = tradingDays(cfg.sessions);
      var open = 9 * 3600 + 15 * 60, close = 15 * 3600 + 30 * 60;
      days.forEach(function (d) {
        for (var t = open; t < close; t += cfg.step) {
          var ts = d + t;
          if (ts <= nowIst) slots.push(ts);
        }
      });
    } else {
      var n = cfg.count, end = Math.floor(nowIst / 86400) * 86400;
      for (var i = n - 1; i >= 0; i--) {
        var ts2 = end - i * cfg.days * 86400;
        var dow = new Date(ts2 * 1000).getUTCDay();
        if (cfg.days === 1 && (dow === 0 || dow === 6)) continue;
        slots.push(ts2);
      }
    }
    return slots;
  }

  /* Seeded random walk, rescaled so the last close equals the live price. */
  function genCandles(symbol, tf) {
    var inst = D.findInstrument(symbol);
    var slots = timeSlots(tf);
    var rand = rng(hash(symbol + tf));
    var cfg = TF[tf];
    var vol = cfg.intraday ? 0.0016 : (cfg.days === 1 ? 0.011 : cfg.days === 7 ? 0.024 : 0.05);
    var drift = (rand() - 0.45) * vol * 0.25;
    var raw = [], p = 100;
    for (var i = 0; i < slots.length; i++) {
      var o = p;
      var c = o * (1 + drift + (rand() - 0.5) * 2 * vol);
      var hi = Math.max(o, c) * (1 + rand() * vol * 0.6);
      var lo = Math.min(o, c) * (1 - rand() * vol * 0.6);
      raw.push([o, hi, lo, c]);
      p = c;
    }
    var k = inst.price / (raw.length ? raw[raw.length - 1][3] : 1);
    var baseVol = (inst.volume || 2e6) / (cfg.intraday ? 75 : 1);
    return raw.map(function (r, idx) {
      return {
        time: slots[idx],
        open: +(r[0] * k).toFixed(2), high: +(r[1] * k).toFixed(2),
        low: +(r[2] * k).toFixed(2), close: +(r[3] * k).toFixed(2),
        volume: Math.round(baseVol * (0.5 + rand()) * (1 + Math.abs(r[3] / r[0] - 1) * 40))
      };
    });
  }

  function fmtVol(v) { return v >= 1e7 ? (v / 1e7).toFixed(2) + ' Cr' : v >= 1e5 ? (v / 1e5).toFixed(2) + ' L' : v >= 1e3 ? (v / 1e3).toFixed(1) + 'K' : String(v); }

  function create(opts) {
    var el = document.getElementById('chart');
    var tf = opts.tf || 'ALL', mode = 'candle';
    var symbol = opts.symbol;
    var candles = [];
    var hostBox = document.getElementById('chart-container');

    var chart = LightweightCharts.createChart(el, {
      width: el.clientWidth, height: el.clientHeight,
      layout: { background: { type: 'solid', color: 'transparent' }, textColor: '#d1d4dc', fontFamily: 'Geist, Inter, sans-serif', fontSize: 12 },
      grid: { vertLines: { visible: false }, horzLines: { visible: false } },
      // crosshair price / date boxes as on TradingView's dark theme (the library default #131722 is invisible on black)
      crosshair: { mode: 0, vertLine: { labelBackgroundColor: '#363a45' }, horzLine: { labelBackgroundColor: '#363a45' } },
      // axis boundaries as on TradingView's dark theme: a thin #2a2e39 line (same as the indicator panes), not a bright one
      rightPriceScale: { autoScale: true, borderVisible: true, borderColor: '#2a2e39', scaleMargins: { top: 0.05, bottom: 0.1 }, minimumWidth: 68 },
      timeScale: { borderVisible: true, borderColor: '#2a2e39', timeVisible: true, secondsVisible: false, rightOffset: 12, minBarSpacing: 0.5 },
      handleScroll: true, handleScale: true
    });
    var candle = chart.addCandlestickSeries({
      upColor: '#26a69a', downColor: '#f23645', borderUpColor: '#26a69a', borderDownColor: '#f23645',
      wickUpColor: '#26a69a', wickDownColor: '#f23645', wickVisible: true, priceFormat: { type: 'price', minMove: 0.01 }
    });
    var line = chart.addLineSeries({ color: '#26a69a', lineWidth: 2, visible: false, priceLineVisible: false, lastValueVisible: false });
    var volume = chart.addHistogramSeries({ priceFormat: { type: 'volume' }, priceScaleId: 'vol', lastValueVisible: false, priceLineVisible: false });
    chart.priceScale('vol').applyOptions({ scaleMargins: { top: 0.85, bottom: 0 } });

    global.bigChart = chart;
    global.bigCandleSeries = candle;
    global.currentTicker = symbol;

    /* The price and change beside the name are the DAY quote (live price vs previous close) on every timeframe, as on
       TradingView / the broker. They used to be the last candle vs the one before it, so 5m showed the last 5 minutes'
       move (TATACAP +0.27% while the day was -0.32%) and the 15:25 bar's close instead of the 15:30 auction close.
       Falls back to that candle-over-candle figure only while no quote is loaded. The OHLC/Vol values follow the
       candle under the cursor as before. */
    function dayQuote() {
      var inst = D.findInstrument(symbol);
      return inst && String(inst.symbol || '').toUpperCase() === String(symbol || '').toUpperCase()
        && inst.price > 0 && inst.prevClose > 0 ? inst : null;
    }
    function legend(c) {
      c = c || candles[candles.length - 1];
      if (!c) return;
      var q = dayQuote(), chg, pct;
      if (q) { chg = q.price - q.prevClose; pct = chg / q.prevClose * 100; }
      else {
        var last = candles[candles.length - 1], prev = candles.length > 1 ? candles[candles.length - 2] : last;
        chg = last.close - (prev.close || last.open); pct = prev.close ? chg / prev.close * 100 : 0;
      }
      var up = c.close >= c.open;
      var lp = document.getElementById('chart-price'); if (lp) lp.textContent = '₹' + UI.fmtNum(q ? q.price : candles[candles.length - 1].close);
      document.getElementById('ohlc-open').textContent = UI.fmtNum(c.open);
      document.getElementById('ohlc-high').textContent = UI.fmtNum(c.high);
      document.getElementById('ohlc-low').textContent = UI.fmtNum(c.low);
      var cl = document.getElementById('ohlc-close');
      cl.textContent = UI.fmtNum(c.close); cl.className = up ? 'ui-text-green' : 'ui-text-red';
      document.getElementById('ohlc-volume').textContent = fmtVol(c.volume || 0);
      var ch = document.getElementById('chart-change');
      ch.textContent = (chg >= 0 ? '+' : '') + UI.fmtNum(chg) + ' (' + (pct >= 0 ? '+' : '') + pct.toFixed(2) + '%)';
      ch.className = chg >= 0 ? 'ui-text-green' : 'ui-text-red';
    }

    var live = D.mode === 'live';
    var loadToken = 0, hasMoreOlder = false, loadingOlder = false;

    /* message laid over the chart (loading / error / empty) */
    function showMsg(text) {
      var m = document.getElementById('chartMsg');
      if (!text) { if (m) m.remove(); return; }
      if (!m) {
        m = document.createElement('div');
        m.id = 'chartMsg';
        hostBox.appendChild(m);
      }
      if (text === 'Loading chart\u2026' && D.loaderHtml) {
        m.style.cssText = 'position:absolute;inset:0;display:grid;place-items:center;z-index:5;pointer-events:none;background:rgba(0,0,0,0.58);backdrop-filter:blur(4px);-webkit-backdrop-filter:blur(4px);';
        m.innerHTML = D.loaderHtml(text, true);
      } else {
        m.style.cssText = 'position:absolute;inset:0;display:grid;place-items:center;z-index:5;pointer-events:none;color:var(--text-secondary,#9a9aa6);font:500 13px var(--font-body,"Inter",sans-serif);text-align:center;padding:24px;';
        m.textContent = text;
      }
    }
    function setAll(list) {
      candle.setData(list.map(function (c) { return { time: c.time, open: c.open, high: c.high, low: c.low, close: c.close }; }));
      line.setData(list.map(function (c) { return { time: c.time, value: c.close }; }));
      volume.setData(list.map(function (c) { return { time: c.time, value: c.volume, color: c.close >= c.open ? 'rgba(8,153,129,.45)' : 'rgba(242,54,69,.45)' }; }));
    }

    /* chart-pro engines expect intraday times as REAL UTC epoch (they add +5.5 h for labels), so the
       chart's own axis + crosshair must show IST too. Daily/weekly/monthly times are UTC midnight of the date. */
    var MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    var DOW = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
    function p2(n) { return n < 10 ? '0' + n : '' + n; }
    function setAxis(intraday) {
      var off = intraday ? IST * 1000 : 0;
      chart.applyOptions({
        timeScale: {
          tickMarkFormatter: function (t, type) {
            var d = new Date((typeof t === 'number' ? t * 1000 : Date.UTC(t.year, t.month - 1, t.day)) + off);
            if (type === 0) return '' + d.getUTCFullYear();
            if (type === 1) return MON[d.getUTCMonth()];
            // intraday: Lightweight Charts flags mid-session marks as "day" too; only the session's first bar (09:15) is a date mark
            if (intraday && type >= 2) {
              var hh = d.getUTCHours(), mm = d.getUTCMinutes();
              return (hh === 9 && mm < 30) ? '' + d.getUTCDate() : p2(hh) + ':' + p2(mm);
            }
            if (type === 2) return '' + d.getUTCDate();
            return p2(d.getUTCHours()) + ':' + p2(d.getUTCMinutes());
          }
        },
        localization: {
          timeFormatter: function (t) {
            var d = new Date((typeof t === 'number' ? t * 1000 : Date.UTC(t.year, t.month - 1, t.day)) + off);
            var date = DOW[d.getUTCDay()] + ' ' + p2(d.getUTCDate()) + ' ' + MON[d.getUTCMonth()] + " '" + String(d.getUTCFullYear()).slice(2);   // "Mon 23 Nov '26" (TradingView)
            return intraday ? date + '  ' + p2(d.getUTCHours()) + ':' + p2(d.getUTCMinutes()) : date;
          }
        }
      });
    }

    var holdOlderUntil = 0;
    function apply(list, more) {
      holdOlderUntil = Date.now() + 1200;
      setAxis(!!TF[baseTf(tf)].intraday);
      candles = list;
      hasMoreOlder = !!more;
      global._chartCandles = candles;
      global._lastFormingRange = tf;
      setAll(candles);
      var n = candles.length, show = RANGES[tf] !== undefined ? RANGES[tf] : (TF[tf].intraday ? 120 : 110);
      if (show === 0) chart.timeScale().fitContent();
      else chart.timeScale().setVisibleLogicalRange({ from: Math.max(0, n - show), to: n + 6 });
      legend();
      if (global.IndicatorEngine) global.IndicatorEngine.onCandlesLoaded(candles, tf);
      if (global.toolManager) global.toolManager._needsRedraw = true;
      if (cd) cd.update();
    }

    function load() {
      if (!live) {
        var gen = genCandles(symbol, baseTf(tf));
        if (TF[baseTf(tf)].intraday) gen.forEach(function (c) { c.time -= IST; });   // demo times are IST wall clock -> real UTC
        apply(gen, false);
        return;
      }
      var token = ++loadToken;
      hasMoreOlder = false;
      if (!D.isKnown(symbol)) { candles = []; global._chartCandles = candles; setAll([]); showMsg('No instrument called \u201c' + String(symbol).replace(/[^A-Za-z0-9&_.\-]/g, '') + '\u201d. Use search to find the right symbol.'); return; }
      showMsg('Loading chart\u2026');
      D.setWatch('view', [symbol]);                          // the socket follows the symbol on screen
      D.ensureInstruments([symbol]);
      D.getChartCandles(symbol, baseTf(tf)).then(function (res) {
        if (token !== loadToken) return;                     // symbol / timeframe changed meanwhile
        if (!res.candles.length) {
          candles = []; global._chartCandles = candles; setAll([]);
          showMsg('No ' + (TF[baseTf(tf)] ? TF[baseTf(tf)].label : '') + ' chart data stored for ' + symbol + ' yet.');
          return;
        }
        showMsg('');
        apply(res.candles, res.hasMore);
        catchUp(token, res, 0);
      }).catch(function () {
        if (token !== loadToken) return;
        showMsg('Could not load chart data. Check your connection and try again.');
      });
    }

    /* A symbol nobody was subscribed to opens before the server has today's bars: the first answer says "backfilling" and
       ends at the previous session. Re-read the newest bars after 5 / 10 / 20 / 40 s until today's candles are there, so
       the gap fills without a reload (the live feed meanwhile only moves the last candle). */
    var CATCHUP_MS = [5000, 10000, 20000, 40000, 60000];          // ~2¼ min: a repair queued behind a busy provider took 68 s (CUPID)
    function behind(res) {
      if (!live || !TF[baseTf(tf)] || !TF[baseTf(tf)].intraday) return false;
      if (res.backfilling) return true;
      if (!D.getMarketStatus().open) return false;
      var last = res.candles[res.candles.length - 1], b = baseTf(tf);
      var lagMax = b === '5m' ? 900 : b === '15m' ? 2100 : 0;         // 30m / 1h rely on the backfilling flag only
      return !!(last && lagMax && Date.now() / 1000 - last.time > lagMax);
    }
    function catchUp(token, res, n) {
      if (n >= CATCHUP_MS.length || !behind(res)) return;
      setTimeout(function () {
        if (token !== loadToken) return;                     // symbol / timeframe changed meanwhile
        D.refreshChartCandles(symbol, baseTf(tf)).then(function (res2) {
          if (token !== loadToken || !res2 || !res2.candles.length) return;
          var oldLast = candles[candles.length - 1], arr = res2.candles, newLast = arr[arr.length - 1];
          if (newLast && (!oldLast || newLast.time > oldLast.time || arr.length > candles.length)) {
            if (oldLast && oldLast.time > newLast.time) arr.push(oldLast);   // keep a forming candle the feed opened past the server's last bar
            apply(arr, res2.hasMore);
          }
          catchUp(token, res2, n + 1);
        }).catch(function () { catchUp(token, res, n + 1); });
      }, CATCHUP_MS[n]);
    }

    /* scroll to the left edge of ANY timeframe -> page in older bars (the store fetches one more page with before=) */
    chart.timeScale().subscribeVisibleLogicalRangeChange(function (r) {
      if (!live || !r || !hasMoreOlder || loadingOlder || !candles.length) return;
      if (r.from > 15 || Date.now() < holdOlderUntil) return;      // not at the left edge, or the range was just set by a (re)load
      loadingOlder = true;
      var token = loadToken, oldLen = candles.length;
      D.getOlderChartCandles(symbol, baseTf(tf)).then(function (res) {
        loadingOlder = false;
        if (token !== loadToken) return;
        hasMoreOlder = res.hasMore;
        var arr = res.candles, added = arr.length - oldLen;
        if (added <= 0) { hasMoreOlder = false; return; }
        var local = candles[candles.length - 1];             // keep the forming candle the live feed has been moving
        if (arr.length && arr[arr.length - 1].time === local.time) arr[arr.length - 1] = local;
        else if (!arr.length || local.time > arr[arr.length - 1].time) arr.push(local);
        var vr = chart.timeScale().getVisibleLogicalRange();
        candles = arr;
        global._chartCandles = candles;
        setAll(candles);
        if (vr) chart.timeScale().setVisibleLogicalRange({ from: vr.from + added, to: vr.to + added });
        if (global.IndicatorEngine) global.IndicatorEngine.onCandlesLoaded(candles, tf);
        if (global.toolManager) global.toolManager._needsRedraw = true;
      }).catch(function () { loadingOlder = false; });
    });

    /* start time of the candle that contains "now" (IST-as-UTC seconds), or null when the market is shut */
    function currentSlot() {
      var st = D.getMarketStatus();
      if (!st.open) return null;
      var base = baseTf(tf), nowIst = Math.floor(Date.now() / 1000) + IST;
      var day = Math.floor(nowIst / 86400) * 86400, min = Math.floor((nowIst - day) / 60);
      if (TF[base].intraday) {
        var step = TF[base].step / 60;
        if (min < 555 || min >= 930) return null;
        return day + (555 + Math.floor((min - 555) / step) * step) * 60 - IST;   // real UTC, like the loaded candles
      }
      if (base === '1W') return day - ((new Date(day * 1000).getUTCDay() + 6) % 7) * 86400;
      if (base === '1M') { var d = new Date(day * 1000); return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1) / 1000; }
      return day;                                            // 1D and the range presets
    }

    /* live tick: move the forming (last) candle with the instrument price */
    function tick() {
      var inst = D.findInstrument(symbol), last = candles[candles.length - 1];
      if (!last || !(inst && inst.price > 0)) return;                 // no live price yet: never draw a 0 into the candle
      if (live) {
        var slot = currentSlot();
        if (slot && slot > last.time && inst.price > 0) {      // a new period started: open its candle at the previous close
          last = { time: slot, open: last.close, high: Math.max(last.close, inst.price), low: Math.min(last.close, inst.price), close: inst.price, volume: 0 };
          candles.push(last);
        }
      }
      last.close = inst.price;
      last.high = Math.max(last.high, inst.price);
      last.low = Math.min(last.low, inst.price);
      candle.update({ time: last.time, open: last.open, high: last.high, low: last.low, close: last.close });
      line.update({ time: last.time, value: last.close });
      volume.update({ time: last.time, value: last.volume, color: last.close >= last.open ? 'rgba(8,153,129,.45)' : 'rgba(242,54,69,.45)' });
      legend(last);
      if (global.IndicatorEngine) global.IndicatorEngine.onCandleUpdate(last);
      if (global.toolManager) global.toolManager._needsRedraw = true;
    }

    chart.subscribeCrosshairMove(function (p) {
      if (!p || !p.time) return legend();
      var c = null;
      for (var i = candles.length - 1; i >= 0; i--) if (candles[i].time === p.time) { c = candles[i]; break; }
      if (c) legend(c);
    });

    function fit() {
      var w = hostBox.clientWidth, h = el.clientHeight || hostBox.clientHeight;
      if (w > 0 && h > 0) chart.resize(w, h);
    }
    if (global.ResizeObserver) new ResizeObserver(fit).observe(hostBox);
    global.addEventListener('resize', fit);

    /* time left until the current bar closes, under the last-price tag on the price axis (intraday only: 5m/15m/30m/1h/4h) */
    var cd = null;
    if (global.LEVERAGE_COUNTDOWN) {
      cd = global.LEVERAGE_COUNTDOWN.attach({
        chart: chart, series: candle, host: el,
        bar: function () { return baseTf(tf); },
        price: function () { var l = candles[candles.length - 1]; return l ? l.close : null; },
        up: function () { var l = candles[candles.length - 1]; return !l || l.close >= l.open; },
        live: function () { return candles.length > 0 && mode === 'candle' && !!(TF[baseTf(tf)] && TF[baseTf(tf)].intraday); }
      });
    }

    /* orders drawn on the chart and placed from it (right-click / axis +): see chart-trading.js */
    var trading = null;
    if (global.LEVERAGE_CHART_TRADING) {
      trading = global.LEVERAGE_CHART_TRADING.attach({
        chart: chart, series: candle, host: el,
        symbol: function () { return symbol; },
        last: function () { var l = candles[candles.length - 1]; return l ? l.close : 0; }
      });
    }

    load();
    return {
      chart: chart,
      setSymbol: function (s) { symbol = s; global.currentTicker = s; load(); },
      setTimeframe: function (t) { tf = t; if (cd) cd.update(); load(); },
      setMode: function (m) {
        mode = m;
        candle.applyOptions({ visible: m === 'candle' });
        line.applyOptions({ visible: m === 'line' });
        if (cd) cd.update();
      },
      startOrder: function () { if (trading && trading.startDraft) trading.startDraft(); },
      tick: tick, resize: fit
    };
  }

  global.LEVERAGE_CHART_PAGE = { create: create, TF: TF, RANGES: RANGES };
})(window);
