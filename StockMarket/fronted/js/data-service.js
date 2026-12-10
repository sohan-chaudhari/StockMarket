/* ==========================================================
   LEVERAGE — data service (extends window.LEVERAGE_DATA)
   Loaded AFTER mock-data.js. LEVERAGE_DATA keeps the exact same surface the
   pages already use; this file adds:
     LEVERAGE_DATA.mode          'mock' | 'live'
     LEVERAGE_DATA.ready         Promise — resolves when the data source is usable
     LEVERAGE_DATA.backend       { online, marketOpen, checkedAt, error }
     LEVERAGE_DATA.onReady(fn)   convenience wrapper
     LEVERAGE_DATA.logoUrl(sym)  /logos/<SYM>.svg  (backend generates initials when no file)
     LEVERAGE_DATA.logoHtml(sym) <span.ticker-avatar><img></span> with letter fallback
     LEVERAGE_DATA.INSTRUMENTS   { TICKER: {symbol,name,logo,exchange,price,prevClose,pct} } (all ~5.8k)

   LIVE mode (Phase 3): page boot code (DOMContentLoaded handlers) is held until the
   data is hydrated, so pages render real data on first paint without being edited.
     - instruments : /api/all-stocks, cached in IndexedDB keyed by /api/stocks-version
     - INDICES     : /api/live-prices (NIFTY, SENSEX, BANKNIFTY, FINNIFTY, MIDCAP)
     - STOCKS      : /api/screener working set (sector, price, volume) + movers for cap tags
     - search/tape : real 5.8k-stock search, ticker tape from real movers
   Fields the backend does not provide (P/E, ROE, AI score, rating, target ...) stay
   null — pages show "—" (Phase 11 decides what to build / hide).
   ========================================================== */
(function (global) {
  var D = global.LEVERAGE_DATA;
  var CFG = global.LEVERAGE_CONFIG || { useMock: true };
  var API = global.LEVERAGE_API;
  if (!D) return;                                   // mock-data.js must load first

  D.mode = CFG.useMock || !API ? 'mock' : 'live';
  D.backend = { online: false, marketOpen: null, checkedAt: null, error: null };
  D.INSTRUMENTS = {};

  function log() {
    if (CFG.debug && global.console) console.log.apply(console, ['[LEVERAGE]'].concat([].slice.call(arguments)));
  }

  /* ---------- logos (both modes) ---------- */
  /* true when the symbol is an index, a working-set stock or any listed instrument */
  D.isKnown = function (sym) {
    sym = String(sym || '').toUpperCase();
    if (D.mode !== 'live') return true;
    return !!(D.INSTRUMENTS[sym] || D.INDICES.some(function (x) { return x.symbol === sym; }) || D.STOCKS.some(function (x) { return x.symbol === sym; }));
  };
  D.logoUrl = function (sym) {
    return (CFG.apiBase || '') + '/logos/' + encodeURIComponent(String(sym || '').toUpperCase()) + '.svg';
  };
  D.logoHtml = function (sym, size) {
    var s = String(sym || '');
    var letter = s.charAt(0).toUpperCase();
    if (D.mode !== 'live') return '<span class="ticker-avatar" aria-hidden="true">' + letter + '</span>';
    var st = size ? ' style="width:' + size + 'px;height:' + size + 'px;"' : '';
    return '<span class="ticker-avatar has-logo" aria-hidden="true"' + st + '>' +
      '<img src="' + D.logoUrl(s) + '" alt="" loading="lazy" decoding="async" ' +
      'onerror="this.remove()" /></span>';
  };

  /* ---------- tiny IndexedDB key-value (cache; never required) ---------- */
  var idbP = null;
  function idb() {
    if (idbP) return idbP;
    idbP = new Promise(function (res) {
      try {
        var rq = global.indexedDB.open('leverage_cache', 1);
        rq.onupgradeneeded = function () { rq.result.createObjectStore('kv'); };
        rq.onsuccess = function () { res(rq.result); };
        rq.onerror = function () { res(null); };
      } catch (e) { res(null); }
    });
    return idbP;
  }
  function kvGet(k) {
    return idb().then(function (db) {
      if (!db) return null;
      return new Promise(function (res) {
        try { var r = db.transaction('kv').objectStore('kv').get(k); r.onsuccess = function () { res(r.result || null); }; r.onerror = function () { res(null); }; }
        catch (e) { res(null); }
      });
    });
  }
  function kvSet(k, v) {
    return idb().then(function (db) {
      if (!db) return;
      return new Promise(function (res) {
        try { var tx = db.transaction('kv', 'readwrite'); tx.objectStore('kv').put(v, k); tx.oncomplete = res; tx.onerror = res; }
        catch (e) { res(); }
      });
    });
  }

  var INDEX_SYMS = ['NIFTY', 'SENSEX', 'BANKNIFTY', 'FINNIFTY', 'MIDCAP'];
  var hydrators = [];                               // later phases register here
  D.registerHydrator = function (fn) { hydrators.push(fn); };

  function probe() {
    return API.get('/api/health', null, { retries: 1, timeout: 6000 }).then(function (h) {
      D.backend = { online: true, marketOpen: !!h.market_open, checkedAt: Date.now(), error: null };
      log('backend online', h);
    }).catch(function (e) {
      D.backend = { online: false, marketOpen: null, checkedAt: Date.now(), error: e.detail || e.message };
      log('backend unreachable', e);
    });
  }

  /* ---------- live data shaping ---------- */
  function num(v) { v = Number(v); return isFinite(v) ? v : null; }

  function applyLivePrice(inst, q) {
    if (!inst || !q) return;
    var p = num(q.current_price != null ? q.current_price : q.current);
    if (p == null || p <= 0) return;
    inst.price = p;
    var pc = num(q.prev_close);
    if (pc != null && pc > 0) inst.prevClose = pc;
    if (num(q.open) > 0) inst.open = num(q.open);
    if (num(q.high) > 0) inst.high = num(q.high);
    if (num(q.low) > 0) inst.low = num(q.low);
    if (num(q.volume) != null && q.volume > 0) inst.volume = num(q.volume);
  }

  /* an instrument that is not in the working set (any of the ~5.8k) */
  var extras = {};
  function makeExtra(sym) {
    var m = D.INSTRUMENTS[sym];
    if (!m) return null;
    return extras[sym] || (extras[sym] = {
      symbol: m.symbol, name: m.name, sector: '', cap: '', exchange: m.exchange,
      price: m.price, prevClose: m.prevClose, volume: 0, avgVol: 0,
      pe: null, pb: null, roe: null, mcapCr: null, divYield: null, w52H: null, w52L: null,
      aiScore: null, rating: '', target: null, sl: null, _extra: true
    });
  }

  /* fetch live quotes for symbols and fold them into whichever object represents them */
  D.ensureInstruments = function (syms) {
    syms = (syms || []).map(function (s) { return String(s || '').toUpperCase(); }).filter(Boolean);
    if (D.mode !== 'live' || !syms.length) return Promise.resolve();
    return API.post('/api/live-prices', { tickers: syms }, { noCsrf: true }).then(function (data) {
      syms.forEach(function (s) {
        var inst = D.INDICES.find(function (x) { return x.symbol === s; }) ||
                   D.STOCKS.find(function (x) { return x.symbol === s; }) || makeExtra(s);
        applyLivePrice(inst, data && data[s]);
      });
    }).catch(function (e) { log('ensureInstruments failed', e); });
  };

  /* one live quote (WebSocket / REST) folded into whichever object represents the symbol */
  D._applyQuote = function (sym, q) {
    sym = String(sym || '').toUpperCase();
    var inst = D.INDICES.find(function (x) { return x.symbol === sym; }) ||
               D.STOCKS.find(function (x) { return x.symbol === sym; }) || extras[sym];
    var before = inst ? inst.price : null;
    if (inst) applyLivePrice(inst, q);
    var meta = D.INSTRUMENTS[sym];
    if (meta && q) {
      var p = num(q.current_price != null ? q.current_price : q.current), pc = num(q.prev_close);
      if (p > 0) { meta.price = p; if (pc > 0) { meta.prevClose = pc; meta.pct = ((p - pc) / pc) * 100; } }
    }
    return !!inst && inst.price !== before;
  };

  /* ---------- hydrators ---------- */
  function hydrateInstruments() {
    return Promise.all([
      API.get('/api/stocks-version', null, { retries: 1 }).catch(function () { return null; }),
      kvGet('instruments')
    ]).then(function (r) {
      var ver = r[0] && r[0].version, cached = r[1];
      if (cached && ver && cached.version === ver && cached.list && cached.list.length) { log('instruments from cache', cached.list.length); return cached.list; }
      return API.get('/api/all-stocks', null, { timeout: 30000 }).then(function (list) {
        kvSet('instruments', { version: ver || null, list: list, at: Date.now() });
        return list;
      }).catch(function (e) { if (cached && cached.list) return cached.list; throw e; });
    }).then(function (list) {
      var map = D.INSTRUMENTS = {};
      list.forEach(function (x) {
        var t = String(x.ticker || '').toUpperCase();
        if (!t || x.exchange === 'INDEX' || INDEX_SYMS.indexOf(t) >= 0) return;   // MIDCAP the stock is a Kotak ETF — indices come from live-prices
        var price = num(x.basePrice), pct = num(x.changePercent != null ? x.changePercent : x.change_pct) || 0;
        map[t] = { symbol: t, name: x.name || t, logo: x.logo || '', exchange: x.exchange || 'NSE',
                   price: price || 0, prevClose: price && pct > -100 ? price / (1 + pct / 100) : price || 0, pct: pct };
      });
      D.INSTRUMENT_LIST = Object.keys(map).map(function (k) { return map[k]; });
      log('instruments ready', D.INSTRUMENT_LIST.length);
    });
  }

  function hydrateIndices() {
    return API.post('/api/live-prices', { tickers: INDEX_SYMS }, { noCsrf: true }).then(function (data) {
      D.INDICES.forEach(function (ix) { applyLivePrice(ix, data && data[ix.symbol]); });
      var mid = D.INDICES.find(function (x) { return x.symbol === 'MIDCAP'; });
      if (mid) mid.name = 'NIFTY MIDCAP';
    });
  }

  var movers = null;
  function hydrateStocks() {
    return Promise.all([
      API.get('/api/screener', { page_size: 500 }, { timeout: 30000 }),
      API.get('/api/market-movers').catch(function () { return null; })
    ]).then(function (r) {
      var rows = (r[0] && r[0].data) || [];
      movers = r[1];
      var capOf = {};
      if (movers) ['gainers', 'losers', 'most_active', 'volume_shockers'].forEach(function (k) {
        (movers[k] || []).forEach(function (m) { if (m.cap) capOf[String(m.ticker).toUpperCase()] = m.cap.charAt(0).toUpperCase() + m.cap.slice(1); });
      });
      var out = [];
      rows.forEach(function (x) {
        var sym = String(x.ticker || '').toUpperCase();
        var price = num(x.price);
        if (!sym || !price || price <= 0) return;
        var chg = num(x.change) || 0;
        var meta = D.INSTRUMENTS[sym];
        out.push({
          symbol: sym, name: x.name || (meta && meta.name) || sym, sector: x.sector || '', cap: capOf[sym] || '',
          exchange: (meta && meta.exchange) || 'NSE',
          price: price, prevClose: price - chg > 0 ? price - chg : price,
          volume: num(x.volume) || 0, avgVol: num(x.avg_volume) || 0,
          pe: null, pb: null, roe: null, mcapCr: null, divYield: null, w52H: null, w52L: null,
          aiScore: null, rating: '', target: null, sl: null, _live: true
        });
      });
      if (out.length) {                              // keep array identity: pages hold D.STOCKS
        D.STOCKS.length = 0;
        out.forEach(function (s) { D.STOCKS.push(s); });
      }
      log('stocks working set', D.STOCKS.length);
    });
  }

  function hydrateCurrentTicker() {
    var m = /[?&](?:ticker|symbol)=([^&]+)/i.exec(global.location.search);
    if (!m) return Promise.resolve();
    var sym = decodeURIComponent(m[1]).toUpperCase();
    return D.ensureInstruments([sym]);
  }


  /* ---------- real chart series (live) ----------
     D.getSeries(symbol, range) -> Promise<{ points, history }>   (both modes)
       range 1D : 5m bars of the last session (previous session too if it just opened)
       range 1W : 15m bars of the last 5 sessions
       range 1M : last 22 daily bars      1Y : last 250      ALL : everything (500 cap)
     Times follow the demo convention ("IST-as-UTC": real UTC epoch + 19800 s) so the
     axis reads in IST. `history` holds the bars before the window, so the chart can
     be scrolled back. Raw bars are cached for 60 s per symbol. */
  var IST_S = 19800;
  var barsCache = {};
  function istDay(t) { return new Date(t * 1000).toISOString().slice(0, 10); }   // t already IST-as-UTC

  function fetchBars(sym, kind) {
    var key = sym + '|' + kind, hit = barsCache[key];
    if (hit && Date.now() - hit.at < 60000) return hit.p;
    var req = kind === 'D'
      ? API.get('/api/stock-data/range', { ticker: sym, range: '5Y' }, { timeout: 30000 })
      : kind === 'W' ? API.get('/api/stock-data/weekly', { ticker: sym }, { timeout: 30000 })
      : kind === 'M' ? API.get('/api/stock-data/monthly', { ticker: sym }, { timeout: 30000 })
      : API.get('/api/stock-data/intraday', { ticker: sym, interval: kind }, { timeout: 30000 });
    var p = req.then(function (rows) {
      var out = [];
      (rows || []).forEach(function (r) {
        var o = num(r.open), h = num(r.high), l = num(r.low), c = num(r.close);
        if (!(c > 0) || !(o > 0) || !(h > 0) || !(l > 0)) return;
        var t;
        if (typeof r.time === 'number') t = r.time + IST_S;
        else {
          var m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(r.time));
          if (!m) return;
          t = Date.UTC(+m[1], +m[2] - 1, +m[3]) / 1000 + 15 * 3600 + 30 * 60;   // daily bar sits at the 15:30 close
        }
        out.push({ time: t, open: o, high: h, low: l, close: c, value: c, volume: num(r.volume) || 0 });
      });
      out.sort(function (a, b) { return a.time - b.time; });
      var ded = [];
      out.forEach(function (b) { if (ded.length && ded[ded.length - 1].time === b.time) ded[ded.length - 1] = b; else ded.push(b); });
      return ded;
    });
    barsCache[key] = { at: Date.now(), p: p };
    p.catch(function () { delete barsCache[key]; });
    return p;
  }

  function liveSeries(sym, range) {
    if (range === '1D' || range === '1W') {
      return fetchBars(sym, range === '1D' ? '5m' : '15m').then(function (bars) {
        if (!bars.length) return { points: [], history: [] };
        var days = [];
        bars.forEach(function (b) { var d = istDay(b.time); if (days[days.length - 1] !== d) days.push(d); });
        var take = range === '1W' ? 5 : 1;
        if (range === '1D' && bars.filter(function (b) { return istDay(b.time) === days[days.length - 1]; }).length < 12 && days.length > 1) take = 2;
        var keep = days.slice(-take);
        var start = bars.findIndex(function (b) { return keep.indexOf(istDay(b.time)) >= 0; });
        return { points: bars.slice(start), history: bars.slice(0, start) };
      });
    }
    return fetchBars(sym, 'D').then(function (bars) {
      var n = range === '1M' ? 22 : range === '1Y' ? 250 : bars.length;
      var start = Math.max(0, bars.length - n);
      return { points: bars.slice(start), history: bars.slice(0, start) };
    });
  }

  D.getSeries = function (sym, range) {
    sym = String(sym || '').toUpperCase();
    if (D.mode !== 'live') {
      var pts = D.generateSeries(sym, range);
      return Promise.resolve({ points: pts, history: D.generateHistory(sym, range, pts) });
    }
    return liveSeries(sym, range === 'ALL' ? 'ALL' : range).catch(function (e) {
      log('series failed', sym, range, e);
      return { points: [], history: [], error: true };
    });
  };


  /* ---------- full-chart candles (chart.html) ----------
     D.getChartCandles(sym, tf) -> Promise<{ candles, hasMore }>
       tf: 5m 15m 30m 1h (30m/1h are built from 5m on NSE session boundaries)
           1D 3M 6M 1Y ALL (daily, newest 1500 bars)   1W   1M
     Time convention of the chart-pro engines: intraday = REAL UTC epoch seconds (they add
     +5.5 h themselves for labels); daily / weekly / monthly = UTC midnight of the IST date.
     D.getOlderDaily(sym, firstBarTime) pages further back for the daily chart. */
  var SESSION_OPEN_MIN = 9 * 60 + 15, SESSION_CLOSE_MIN = 15 * 60 + 30;

  function aggregate(bars, stepMin) {
    var out = [], cur = null;
    bars.forEach(function (b) {
      var day = Math.floor(b.time / 86400) * 86400;
      var min = Math.floor((b.time - day) / 60);
      if (min < SESSION_OPEN_MIN || min >= SESSION_CLOSE_MIN) return;
      var t = day + (SESSION_OPEN_MIN + Math.floor((min - SESSION_OPEN_MIN) / stepMin) * stepMin) * 60;
      if (cur && cur.time === t) {
        cur.high = Math.max(cur.high, b.high); cur.low = Math.min(cur.low, b.low);
        cur.close = b.close; cur.value = b.close; cur.volume += b.volume;
      } else {
        cur = { time: t, open: b.open, high: b.high, low: b.low, close: b.close, value: b.close, volume: b.volume };
        out.push(cur);
      }
    });
    return out;
  }

  function mapDailyRows(rows) {
    var out = [];
    (rows || []).forEach(function (r) {
      var o = num(r.open), h = num(r.high), l = num(r.low), c = num(r.close);
      var m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(r.time));
      if (!m || !(c > 0) || !(o > 0) || !(h > 0) || !(l > 0)) return;
      out.push({ time: Date.UTC(+m[1], +m[2] - 1, +m[3]) / 1000, open: o, high: h, low: l, close: c, value: c, volume: num(r.volume) || 0 });
    });
    out.sort(function (a, b) { return a.time - b.time; });
    return out;
  }

  function fetchChartDaily(sym) {
    var key = sym + '|CD', hit = barsCache[key];
    if (hit && Date.now() - hit.at < 60000) return hit.p;
    var p = API.get('/api/stock-data/range/paginated', { ticker: sym, limit: 1500 }, { timeout: 30000 }).then(function (r) {
      return { candles: mapDailyRows(r && r.data), hasMore: !!(r && r.has_more) };
    });
    barsCache[key] = { at: Date.now(), p: p };
    p.catch(function () { delete barsCache[key]; });
    return p;
  }

  D.getChartCandles = function (sym, tf) {
    sym = String(sym || '').toUpperCase();
    var DAY_OFF = 15 * 3600 + 30 * 60;                   // fetchBars() puts daily bars at the 15:30 close
    var wrap = function (candles) { return { candles: candles, hasMore: false }; };
    var toUtc = function (bars) { return bars.map(function (b) { return Object.assign({}, b, { time: b.time - IST_S }); }); };
    if (tf === '5m' || tf === '15m') return fetchBars(sym, tf).then(function (b) { return wrap(toUtc(b)); });
    if (tf === '30m' || tf === '1h') return fetchBars(sym, '5m').then(function (b) { return wrap(toUtc(aggregate(b, tf === '30m' ? 30 : 60))); });
    if (tf === '1W' || tf === '1M') {
      return fetchBars(sym, tf === '1W' ? 'W' : 'M').then(function (bars) {
        return wrap(bars.map(function (b) { return Object.assign({}, b); }));
      });
    }
    return fetchChartDaily(sym);                         // 1D, 3M, 6M, 1Y, ALL
  };

  D.getOlderDaily = function (sym, firstBarTime) {
    sym = String(sym || '').toUpperCase();
    var before = new Date(firstBarTime * 1000).toISOString().slice(0, 10);
    return API.get('/api/stock-data/range/paginated', { ticker: sym, before: before, limit: 1500 }, { timeout: 30000 }).then(function (r) {
      return { candles: mapDailyRows(r && r.data), hasMore: !!(r && r.has_more) };
    });
  };

  /* 52-week range + latest volume from real daily bars (fills the overview "52W" box) */
  D.loadStats = function (sym) {
    sym = String(sym || '').toUpperCase();
    if (D.mode !== 'live') return Promise.resolve();
    return fetchBars(sym, 'D').then(function (bars) {
      var inst = D.INDICES.find(function (x) { return x.symbol === sym; }) ||
                 D.STOCKS.find(function (x) { return x.symbol === sym; }) || makeExtra(sym);
      if (!inst || !bars.length) return;
      var yr = bars.slice(-250);
      inst.w52H = Math.max.apply(null, yr.map(function (b) { return b.high; }));
      inst.w52L = Math.min.apply(null, yr.map(function (b) { return b.low; }));
      var last = bars[bars.length - 1];
      if (!(inst.volume > 0) && last.volume > 0) inst.volume = last.volume;
    }).catch(function (e) { log('stats failed', e); });
  };

  /* ticker news (real: /api/news/search/<SYM>) mapped to the NEWS_ITEMS shape */
  function ago(iso) {
    var t = Date.parse(iso);
    if (!isFinite(t)) return '';
    var m = Math.max(0, Math.round((Date.now() - t) / 60000));
    if (m < 60) return m + 'm ago';
    if (m < 1440) return Math.round(m / 60) + 'h ago';
    return Math.round(m / 1440) + 'd ago';
  }
  D.getTickerNews = function (sym) {
    sym = String(sym || '').toUpperCase();
    if (D.mode !== 'live') return Promise.resolve(D.NEWS_ITEMS.filter(function (n) { return n.ticker === sym; }));
    var nk = 'news|' + sym, nh = barsCache[nk];
    if (nh && Date.now() - nh.at < 120000) return nh.p;
    var np = API.get('/api/news/search/' + encodeURIComponent(sym), null, { timeout: 25000 }).then(function (list) {
      return (Array.isArray(list) ? list : []).slice(0, 12).map(function (a, i) {
        var lab = a.sentiment && a.sentiment.label ? a.sentiment.label : 'Neutral';
        var safeUrl = /^https?:\/\//.test(a.url || '') ? a.url : '';
        var body = '<p>' + String(a.excerpt || a.title || '').replace(/[<>&]/g, function (c) { return { '<': '&lt;', '>': '&gt;', '&': '&amp;' }[c]; }) + '</p>' +
          (safeUrl ? '<p><a href="' + safeUrl + '" target="_blank" rel="noopener noreferrer">Read full story</a></p>' : '');
        var esc = function (x) { return String(x || '').replace(/[<>&"]/g, function (c) { return { '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;' }[c]; }); };
        return { id: 'live-' + sym + '-' + i, title: esc(a.title), ticker: sym, category: 'News',
                 sentiment: lab.charAt(0).toUpperCase() + lab.slice(1).toLowerCase(), time: ago(a.published_at), body: body };
      });
    }).catch(function (e) { log('news failed', e); delete barsCache[nk]; return []; });
    barsCache[nk] = { at: Date.now(), p: np };
    return np;
  };

  /* ---------- search / tape / lookup (live overrides) ---------- */
  function liveOverrides() {
    var mockSearch = D.searchAll;
    D.findInstrument = function (symbol) {
      var s = String(symbol || '').toUpperCase();
      return D.INDICES.find(function (x) { return x.symbol === s; }) ||
             D.STOCKS.find(function (x) { return x.symbol === s; }) ||
             makeExtra(s) || D.STOCKS[0] || D.INDICES[0];
    };

    D.searchAll = function (query) {
      var q = String(query || '').trim().toLowerCase();
      var out = [];
      D.INDICES.forEach(function (x) {
        if (!q || x.symbol.toLowerCase().indexOf(q) >= 0 || x.name.toLowerCase().indexOf(q) >= 0) {
          out.push({ kind: 'Index', symbol: x.symbol, name: x.name, price: x.price, pct: D.pctChange(x), href: 'overview.html?ticker=' + x.symbol });
        }
      });
      var live = {};
      D.STOCKS.forEach(function (x) { live[x.symbol] = x; });
      var scored = [];
      if (!q) {
        D.STOCKS.slice().sort(function (a, b) { return (b.volume || 0) - (a.volume || 0); }).slice(0, 10).forEach(function (x) { scored.push([0, x]); });
      } else {
        (D.INSTRUMENT_LIST || []).forEach(function (m) {
          var sym = m.symbol.toLowerCase(), nm = m.name.toLowerCase(), sc = -1;
          if (sym === q) sc = 0;
          else if (sym.indexOf(q) === 0) sc = 1;
          else if (nm.indexOf(q) === 0) sc = 2;
          else if (sym.indexOf(q) > 0) sc = 3;
          else if (nm.indexOf(' ' + q) >= 0) sc = 4;
          else if (nm.indexOf(q) > 0) sc = 5;
          if (sc >= 0) scored.push([sc * 1000 + (live[m.symbol] ? 0 : 500) + Math.min(sym.length, 99), live[m.symbol] || m]);
        });
        scored.sort(function (a, b) { return a[0] - b[0]; });
      }
      scored.slice(0, 25).forEach(function (p) {
        var x = p[1];
        var price = x.price || 0, pct = x.prevClose ? ((price - x.prevClose) / x.prevClose) * 100 : (x.pct || 0);
        out.push({ kind: 'Stock', symbol: x.symbol, name: x.name, price: price, pct: pct, href: 'overview.html?ticker=' + x.symbol });
      });
      D.MUTUAL_FUNDS.forEach(function (x) {                       // mutual funds stay demo data until a backend source exists
        if (!q || x.name.toLowerCase().indexOf(q) >= 0 || x.category.toLowerCase().indexOf(q) >= 0) {
          out.push({ kind: 'Mutual Fund', symbol: x.name, name: x.category, price: x.nav, pct: x.ret1y || 0, href: 'mf.html' });
        }
      });
      return out;
    };

    D.getTapeItems = function () {
      var items = D.INDICES.map(function (x) { return { symbol: x.symbol, price: x.price, pct: D.pctChange(x) }; });
      var src = movers && movers.most_active && movers.most_active.length ? movers.most_active : null;
      if (src) {
        src.slice(0, 12).forEach(function (m) {
          var t = String(m.ticker).toUpperCase();
          var s = D.STOCKS.find(function (x) { return x.symbol === t; });
          items.push({ symbol: t, price: s ? s.price : Number(m.current_price || m.current), pct: s ? D.pctChange(s) : Number(m.change_pct) || 0 });
        });
      } else {
        D.STOCKS.slice(0, 12).forEach(function (x) { items.push({ symbol: x.symbol, price: x.price, pct: D.pctChange(x) }); });
      }
      return items;
    };
  }

  /* ---------- boot gate (live mode): hold page DOMContentLoaded code until data is ready ---------- */
  var gated = [], gateOpen = false;
  function installBootGate() {
    var orig = document.addEventListener.bind(document);
    document.addEventListener = function (type, fn, opt) {
      if (type === 'DOMContentLoaded' && !gateOpen && typeof fn === 'function') { gated.push([fn, opt]); return; }
      return orig(type, fn, opt);
    };
    D._openGate = function () {
      gateOpen = true;
      document.addEventListener = orig;
      gated.splice(0).forEach(function (g) { try { g[0].call(document, new Event('DOMContentLoaded')); } catch (e) { console.error(e); } });
    };
    // loading veil so the user never sees an empty shell
    var veil = document.createElement('div');
    veil.id = 'lvLoading';
    veil.style.cssText = 'position:fixed;inset:0;z-index:99998;display:grid;place-items:center;background:var(--bg-base,#0b0b0e);color:#9a9aa6;font:500 13px system-ui,sans-serif;letter-spacing:.04em';
    veil.textContent = 'Loading market data…';
    D._veil = veil;
    function addVeil() { if (document.body) document.body.appendChild(veil); }
    if (document.body) addVeil(); else orig('DOMContentLoaded', addVeil);
  }
  function dropVeil() { if (D._veil && D._veil.parentNode) D._veil.remove(); }

  if (D.mode === 'live') {
    installBootGate();
    liveOverrides();
    D.ready = probe().then(function () {
      if (!D.backend.online) return D;               // offline: mock data stays, pages still render
      return hydrateInstruments()
        .then(function () { return Promise.all([hydrateIndices(), hydrateStocks()]); })
        .then(function () { return hydrateCurrentTicker(); })
        .then(function () { return Promise.all(hydrators.map(function (h) { return Promise.resolve().then(h).catch(function (e) { log('hydrator failed', e); }); })); })
        .then(function () { return D; });
    }).catch(function (e) {
      D.backend.error = (e && (e.detail || e.message)) || 'hydrate failed';
      log('hydration failed — falling back to mock data', e);
      return D;
    });
    // release the gate once BOTH the DOM is parsed and the data is ready
    var domReady = new Promise(function (res) {
      if (document.readyState !== 'loading') res();
      else EventTarget.prototype.addEventListener.call(document, 'DOMContentLoaded', function () { res(); });
    });
    Promise.all([D.ready, domReady]).then(function () { dropVeil(); D._openGate(); });
  } else {
    D.ready = Promise.resolve(D);
  }

  D.onReady = function (fn) { return D.ready.then(function () { return fn(D); }); };
  /* D.run(fn): page boot code. mock -> runs immediately (unchanged behaviour);
     live -> runs once real data is hydrated. */
  D.run = function (fn) {
    if (D.mode !== 'live') return fn();
    return D.ready.then(function () { try { fn(); } catch (e) { console.error(e); } });
  };

  /* tiny dev badge so it's always obvious which source a page is running on */
  function badge() {
    if (!document.body || document.getElementById('lvDataBadge')) return;
    if (!CFG.debug && D.mode === 'mock') return;     // silent in the default mock mode
    var b = document.createElement('div');
    b.id = 'lvDataBadge';
    b.style.cssText = 'position:fixed;left:8px;bottom:8px;z-index:99999;padding:2px 8px;border-radius:10px;' +
      'font:600 10px/16px system-ui,sans-serif;letter-spacing:.04em;pointer-events:none;opacity:.85;' +
      'background:rgba(20,20,24,.85);border:1px solid rgba(255,255,255,.15);color:#c8c8d0';
    document.body.appendChild(b);
    D.ready.then(function () {
      var live = D.mode === 'live';
      b.textContent = live ? (D.backend.online ? 'LIVE · backend online' : 'LIVE · backend offline') : 'MOCK DATA';
      b.style.color = live ? (D.backend.online ? '#26a69a' : '#ff6b7a') : '#f0b90b';
    });
  }
  if (document.readyState === 'loading') EventTarget.prototype.addEventListener.call(document, 'DOMContentLoaded', badge);
  else badge();
})(window);
