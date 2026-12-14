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
    // many logo files are white artwork meant for a dark tile, so every logo sits on a per-ticker colour (same palette the backend uses for initials)
    var pal = ['#4f46e5', '#089981', '#2563eb', '#7c3aed', '#db2777', '#ea580c', '#059669', '#d97706', '#475569'];
    var h = 0, up = s.toUpperCase();
    for (var i = 0; i < up.length; i++) h += up.charCodeAt(i);
    var st = ' style="' + (size ? 'width:' + size + 'px;height:' + size + 'px;' : '') + 'background:' + pal[h % pal.length] + ';"';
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
  function kvDel(k) {
    return idb().then(function (db) {
      if (!db) return;
      return new Promise(function (res) {
        try { var tx = db.transaction('kv', 'readwrite'); tx.objectStore('kv').delete(k); tx.oncomplete = res; tx.onerror = res; }
        catch (e) { res(); }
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
    return D.quotes(syms).then(function () {}).catch(function (e) { log('ensureInstruments failed', e); });   // joins the boot's single live-prices call
  };

  var sectorInst = {};                                               // sector indices (filled by initSectors)
  var earlyQ = {};
  /* one live quote (WebSocket / REST) folded into whichever object represents the symbol */
  D._applyQuote = function (sym, q) {
    sym = String(sym || '').toUpperCase();
    var inst = D.INDICES.find(function (x) { return x.symbol === sym; }) ||
               D.STOCKS.find(function (x) { return x.symbol === sym; }) || extras[sym] || sectorInst[sym];
    if (!inst && D.INSTRUMENT_LIST) inst = makeExtra(sym);                         // any listed stock we were sent a price for
    if (!inst && !D.INSTRUMENT_LIST) { earlyQ[sym] = q; return false; }            // arrived before the instrument list: apply it once that is ready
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
        if (!t || x.exchange === 'INDEX' || INDEX_SYMS.indexOf(t) >= 0) return;   // indices come from live-prices (there MIDCAP = NIFTY MIDCAP SELECT)
        var price = num(x.basePrice), pct = num(x.changePercent != null ? x.changePercent : x.change_pct) || 0;
        map[t] = { symbol: t, name: x.name || t, logo: x.logo || '', exchange: x.exchange || 'NSE',
                   price: price || 0, prevClose: price && pct > -100 ? price / (1 + pct / 100) : price || 0, pct: pct };
      });
      D.INSTRUMENT_LIST = Object.keys(map).map(function (k) { return map[k]; });
      Object.keys(earlyQ).forEach(function (k) { D._applyQuote(k, earlyQ[k]); });
      earlyQ = {};
      log('instruments ready', D.INSTRUMENT_LIST.length);
    });
  }

  function pageNeeds() { return NEEDS[(global.location.pathname.split('/').pop() || '').toLowerCase()] || []; }
  var TAPE_SYMBOLS = ['RELIANCE', 'TCS', 'HDFCBANK', 'INFY', 'ICICIBANK', 'BHARTIARTL', 'SBIN', 'ITC', 'LT', 'KOTAKBANK', 'AXISBANK', 'HINDUNILVR'];
  D.orderSymbols = function () {                                     // symbols offered in the portfolio order form (live: watchlist + tape, not the whole screener)
    var seen = {}, out = [];
    (D.getWatchlist ? D.getWatchlist() : []).concat(TAPE_SYMBOLS).forEach(function (s) { if (!seen[s]) { seen[s] = 1; out.push(D.findInstrument(s)); } });
    return out;
  };
  D.tapeStocks = function () { return TAPE_SYMBOLS.map(function (s) { return D.findInstrument(s); }); };
  function urlTicker() { var m = /[?&](?:ticker|symbol)=([^&]+)/i.exec(global.location.search); return m ? decodeURIComponent(m[1]).toUpperCase() : ''; }
  function hydrateIndices() {
    var list = INDEX_SYMS.concat(TAPE_SYMBOLS);                      // one request carries: indices + the ticker tape + (sectors) + the viewed symbol
    var u = urlTicker(); if (u && list.indexOf(u) < 0) list.push(u);
    if (pageNeeds().indexOf('sectors') >= 0) {
      initSectors();
      SECTOR_DEFS.forEach(function (d) { if (list.indexOf(d.ticker) < 0) list.push(d.ticker); });
    }
    return D.quotes(list).then(function () {
      var mid = D.INDICES.find(function (x) { return x.symbol === 'MIDCAP'; });
      if (mid) mid.name = 'NIFTY MIDCAP SELECT';                  // backend MIDCAP = NSE token 99926074 'NIFTY MID SELECT' (not Midcap 100)
    });
  }

  var movers = null;
  function hydrateStocks() {
    return API.get('/api/screener', { page_size: 500 }, { timeout: 30000 }).then(function (r) {
      var rows = (r && r.data) || [];
      var capOf = {};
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
          volume: num(x.volume) || 0, avgVol: num(x.avg_volume) || 0, rsi: num(x.rsi), volRatio: num(x.vol_ratio),
          pe: null, pb: null, roe: null, mcapCr: null, divYield: null, w52H: null, w52L: null,
          aiScore: null, rating: '', target: null, sl: null, _live: true
        });
      });
      if (out.length) {                              // keep array identity: pages hold D.STOCKS
        var prev = {};
        D.STOCKS.forEach(function (x) { prev[x.symbol] = x; });
        D.STOCKS.length = 0;
        out.forEach(function (n) {                   // refresh in place when the row already exists (the table keeps its row objects)
          var o = prev[n.symbol];
          if (o) { Object.keys(n).forEach(function (k) { if (k !== 'price' || !o.price || !o._ticked) o[k] = n[k]; }); D.STOCKS.push(o); }
          else D.STOCKS.push(n);
        });
      }
      log('stocks working set', D.STOCKS.length);
    });
  }
  D.refreshStocks = function () { return D.mode === 'live' ? hydrateStocks().catch(function (e) { log('stocks refresh failed', e); }) : Promise.resolve(); };

  function hydrateCurrentTicker() {
    var m = /[?&](?:ticker|symbol)=([^&]+)/i.exec(global.location.search);
    if (!m) return Promise.resolve();
    var sym = decodeURIComponent(m[1]).toUpperCase();
    return D.ensureInstruments([sym]);
  }


  /* ---------- candle store (live) ----------
     One store per symbol + kind, shared by Overview, the Dashboard mini chart and the Chart page:
       kinds  '5m' '15m' (real UTC seconds)   'D' 'W' 'M' (UTC midnight of the IST date)
     - the first request asks for only the newest N bars (limit), older bars are paged in on demand (before=)
     - kept in memory AND in IndexedDB, so moving between pages / reloading costs ~0 bytes
     - refreshed with a tiny delta (intraday/since, range?after, last 3 weekly bars), never a full download:
         market open  -> intraday every 20 s, daily 45 s, weekly/monthly 5 min
         market closed -> only if the copy was taken before the last 15:30 close
     D.getSeries(sym, range)            Promise<{points, history}>  Overview / mini chart ("IST-as-UTC" times, as the demo)
     D.getChartCandles(sym, tf)         Promise<{candles, hasMore}> Chart page (5m 15m 30m 1h 1D 3M 6M 1Y ALL 1W 1M)
     D.getOlderChartCandles(sym, tf)    Promise<{candles, hasMore}> one more page of history for that tf
     D.loadStats(sym)                   52-week range from the same daily series                              */
  var IST_S = 19800;
  var barsCache = {};                                                // small shared memo (news)
  var CAND = {}, CAND_Q = {}, candDirty = {}, candTimer = null;
  var CAND_PAGE = { '5m': 600, '15m': 400, 'D': 600, 'W': 400, 'M': 200 };

  function candKey(sym, kind) { return sym + '|' + kind; }
  function istDay(t) { return new Date(t * 1000).toISOString().slice(0, 10); }   // t already IST-as-UTC

  function rowToBar(kind, r) {
    var o = num(r.open), h = num(r.high), l = num(r.low), c = num(r.close), t;
    if (!(c > 0) || !(o > 0) || !(h > 0) || !(l > 0)) return null;
    if (kind === 'D') {
      var m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(r.time));
      if (!m) return null;
      t = Date.UTC(+m[1], +m[2] - 1, +m[3]) / 1000;
    } else {
      if (typeof r.time !== 'number') return null;
      t = kind === 'W' || kind === 'M' ? r.time + IST_S : r.time;
    }
    return { time: t, open: o, high: h, low: l, close: c, value: c, volume: num(r.volume) || 0 };
  }
  function mapRows(kind, rows) {
    var out = [];
    (rows || []).forEach(function (r) { var b = rowToBar(kind, r); if (b) out.push(b); });
    return mergeBars([], out);
  }
  function mergeBars(base, extra) {                                  // by time, newer copy wins, ascending
    var map = {};
    base.forEach(function (b) { map[b.time] = b; });
    extra.forEach(function (b) { map[b.time] = b; });
    return Object.keys(map).map(function (k) { return map[k]; }).sort(function (a, b) { return a.time - b.time; });
  }
  function lastCloseMs() {                                           // epoch ms of the last NSE close (15:30 IST on a weekday) that has already passed
    var now = Date.now(), ist = new Date(now + 19800000);
    var t = Date.UTC(ist.getUTCFullYear(), ist.getUTCMonth(), ist.getUTCDate()) + 15.5 * 3600000 - 19800000;
    if (t > now) t -= 86400000;
    for (var i = 0; i < 4; i++) { var wd = new Date(t + 19800000).getUTCDay(); if (wd !== 0 && wd !== 6) break; t -= 86400000; }
    return t;
  }
  function dateOf(t) { return new Date(t * 1000).toISOString().slice(0, 10); }

  function fetchLatest(sym, kind, count) {
    var req = kind === '5m' || kind === '15m' ? API.get('/api/stock-data/intraday/paginated', { ticker: sym, interval: kind, limit: count }, { timeout: 30000 })
      : kind === 'D' ? API.get('/api/stock-data/range/paginated', { ticker: sym, limit: count }, { timeout: 30000 })
      : API.get('/api/stock-data/history-before', { ticker: sym, timeframe: kind === 'W' ? '1W' : '1M', before: 9999999999, limit: count }, { timeout: 30000 });
    return req.then(function (r) { return { bars: mapRows(kind, r && r.data), hasMore: !!(r && r.has_more), backfilling: !!(r && r.backfill_status === 'backfilling') }; });
  }
  function fetchOlder(sym, kind, firstTime, count) {
    var req = kind === '5m' || kind === '15m' || kind === '30m' || kind === '1h' ? API.get('/api/stock-data/intraday/paginated', { ticker: sym, interval: kind, before: firstTime, limit: count }, { timeout: 30000 })
      : kind === 'D' ? API.get('/api/stock-data/range/paginated', { ticker: sym, before: dateOf(firstTime), limit: count }, { timeout: 30000 })
      : API.get('/api/stock-data/history-before', { ticker: sym, timeframe: kind === 'W' ? '1W' : '1M', before: firstTime - IST_S, limit: count }, { timeout: 30000 });
    return req.then(function (r) { return { bars: mapRows(kind, r && r.data), hasMore: !!(r && r.has_more) }; });
  }
  function fetchDelta(sym, kind, st) {
    var n = st.bars.length, last = st.bars[n - 1].time, req;
    if (kind === '5m' || kind === '15m') req = API.get('/api/stock-data/intraday/since', { ticker: sym, interval: kind, since: last - (kind === '5m' ? 600 : 1800) }, { timeout: 20000, retries: 1 })
      .then(function (rows) { return mapRows(kind, Array.isArray(rows) ? rows : (rows && rows.data)); });
    else if (kind === 'D') {
      var back = st.bars[Math.max(0, n - 8)].time;                     // re-read the last 8 bars: they can be corrected after the close
      var gapDays = Math.ceil((Date.now() / 1000 - back) / 86400);
      req = API.get('/api/stock-data/range/paginated', { ticker: sym, after: dateOf(back), limit: Math.min(600, Math.max(20, Math.ceil(gapDays * 5 / 7) + 10)) }, { timeout: 20000, retries: 1 })
        .then(function (r) { return mapRows('D', r && r.data); });
    } else {
      var unit = kind === 'W' ? 7 * 86400 : 30 * 86400;
      var lim = Math.min(400, Math.max(4, Math.ceil((Date.now() / 1000 - last) / unit) + 3));
      req = API.get('/api/stock-data/history-before', { ticker: sym, timeframe: kind === 'W' ? '1W' : '1M', before: 9999999999, limit: lim }, { timeout: 20000, retries: 1 })
        .then(function (r) { return mapRows(kind, r && r.data); });
    }
    return req;
  }

  /* persistence (IndexedDB), debounced, at most 40 series */
  function candSaveSoon(key) {
    candDirty[key] = true;
    clearTimeout(candTimer);
    candTimer = setTimeout(function () {
      var keys = Object.keys(candDirty); candDirty = {};
      kvGet('c2|index').then(function (idx) {
        idx = idx || {};
        keys.forEach(function (k) {
          var st = CAND[k]; if (!st) return;
          idx[k] = Date.now();
          kvSet('c2|' + k, { bars: st.bars.slice(-4000), hasMore: st.hasMore, at: st.at });
        });
        var all = Object.keys(idx);
        if (all.length > 40) {
          all.sort(function (a, b) { return idx[a] - idx[b]; }).slice(0, all.length - 40).forEach(function (k) { delete idx[k]; kvDel('c2|' + k); });
        }
        kvSet('c2|index', idx);
      });
    }, 1500);
  }
  /* copies written by the first version (prefix c1) could contain holes: remove them once */
  setTimeout(function () {
    kvGet('c1|index').then(function (idx) {
      if (!idx) return;
      Object.keys(idx).forEach(function (k) { kvDel('c1|' + k); });
      kvDel('c1|index');
    }).catch(function () {});
  }, 4000);
  function candLoad(key) {
    if (CAND[key]) return Promise.resolve(CAND[key]);
    return kvGet('c2|' + key).then(function (v) {
      if (v && v.bars && v.bars.length && !CAND[key]) CAND[key] = { bars: v.bars, hasMore: !!v.hasMore, at: v.at || 0 };
      return CAND[key] || null;
    });
  }

  /* need(sym, kind, count): a store holding at least `count` newest bars (or all there are), refreshed if stale */
  function need(sym, kind, count) {
    var key = candKey(sym, kind);
    var run = function () {
      return candLoad(key).then(function (st) {
        if (st && (st.bars.length >= count || !st.hasMore)) return refreshIfStale(sym, kind, st, key);
        return fetchLatest(sym, kind, Math.max(count, st ? st.bars.length : 0)).then(function (r) {
          CAND[key] = { bars: r.bars, hasMore: r.hasMore, at: Date.now(), backfilling: r.backfilling };   // backfilling: the server is still filling today's gap
          candSaveSoon(key);
          return CAND[key];
        });
      });
    };
    var p = (CAND_Q[key] || Promise.resolve()).catch(function () {}).then(run);     // calls for one key run one after another, never twice in parallel
    CAND_Q[key] = p;
    return p;
  }
  function refreshIfStale(sym, kind, st, key) {
    var open = D.getMarketStatus().open, age = Date.now() - st.at;
    var intraday = kind === '5m' || kind === '15m';
    var closeMs = lastCloseMs();
    var stale = open ? age > (intraday ? 20000 : kind === 'D' ? 45000 : 300000)
                     : st.at < closeMs + 2 * 3600000 && (age > 300000 || st.at < closeMs);   // end-of-day corrections land within ~2 h of the close
    if (!stale) return Promise.resolve(st);
    return fetchDelta(sym, kind, st).then(function (fresh) {
      if (fresh.length) st.bars = mergeBars(st.bars, fresh);
      st.at = Date.now(); candSaveSoon(key);
      return st;
    }, function () { return st; });                                   // a failed refresh keeps what we have
  }
  function older(sym, kind) {
    var key = candKey(sym, kind);
    return candLoad(key).then(function (st) {
      if (!st || !st.hasMore || !st.bars.length) return st;
      return fetchOlder(sym, kind, st.bars[0].time, CAND_PAGE[kind] || 400).then(function (r) {
        st.bars = mergeBars(r.bars, st.bars); st.hasMore = r.hasMore && r.bars.length > 0; candSaveSoon(key);
        return st;
      });
    });
  }
  function copy(bars) { return bars.map(function (b) { return Object.assign({}, b); }); }

  /* ---- Overview / mini chart ---- */
  function toOverview(kind, bars) {                                  // demo convention: IST wall clock as UTC; a daily bar sits at its 15:30 close
    var off = (kind === 'D' || kind === 'W' || kind === 'M') ? 55800 : IST_S;
    return bars.map(function (b) { return Object.assign({}, b, { time: b.time + off }); });
  }
  /* Overview / mini chart ranges are CANDLE SIZES, as in the old chart (date-only x axis, no clock times):
       1D  daily candles    - opens on the last ~6 months
       1W  weekly candles   - opens on the last 2 years
       1M  monthly candles  - opens on the last 5 years
       1Y  daily candles    - opens on the last 365 days
       ALL weekly candles   - everything stored
     Every series is scrollable back to the first bar we store: the newest page is loaded first, older pages are fetched
     as the chart is scrolled left (D.getOlderSeries). The data comes from the candles table through the stock-data API. */
  var SERIES_SPEC = {
    '1D':  { kind: 'D', count: 600,  view: 130 },
    '1W':  { kind: 'W', count: 400,  view: 104 },
    '1M':  { kind: 'M', count: 200,  view: 60 },
    '1Y':  { kind: 'D', count: 600,  view: 'year' },
    'ALL': { kind: 'W', count: 2000, view: 0 }
  };
  /* The stored weekly history (1996 onwards, from Yahoo) has a few single-week bad prints, e.g. HDFCBANK 2003-03-17 closes at
     38.95 between weeks at 9.7. A listed share cannot jump 1.8x and fall back the next week (NSE price bands are far tighter), so a
     bar far outside BOTH neighbours is skipped for the line only; the table itself is not touched. */
  function dropBadPrints(bars) {
    return bars.filter(function (b, i) {
      if (i === 0 || i === bars.length - 1) return true;
      var p = bars[i - 1].close, n = bars[i + 1].close;
      return !(b.close > 1.8 * Math.max(p, n) || b.close < 0.55 * Math.min(p, n));
    });
  }
  function seriesResult(spec, st) {
    var bars = toOverview(spec.kind, st.bars);
    if (spec.kind === 'W') bars = dropBadPrints(bars);
    var n = spec.view === 'year'
      ? bars.filter(function (b) { return b.time >= bars[bars.length - 1].time - 365 * 86400; }).length
      : (spec.view || bars.length);
    return { points: bars, history: [], hasMore: !!st.hasMore, bar: spec.kind, visibleBars: Math.min(n, bars.length) };
  }
  function liveSeries(sym, range) {
    var spec = SERIES_SPEC[range] || SERIES_SPEC['1Y'];
    return need(sym, spec.kind, spec.count).then(function (st) {
      if (range === 'ALL' && st.bars.length < 8) {                    // a listing younger than 8 weeks: daily candles instead
        spec = SERIES_SPEC['1Y'];
        return need(sym, 'D', spec.count).then(function (d) { return seriesResult({ kind: 'D', view: 0 }, d); });
      }
      return seriesResult(spec, st);
    });
  }
  D.getSeries = function (sym, range) {
    sym = String(sym || '').toUpperCase();
    if (D.mode !== 'live') {
      var pts = D.generateSeries(sym, range);
      return Promise.resolve({ points: pts, history: D.generateHistory(sym, range, pts) });
    }
    return liveSeries(sym, range).catch(function (e) {
      log('series failed', sym, range, e);
      return { points: [], history: [], error: true };
    });
  };
  /* one more page of older bars for the same range (the whole merged series comes back) */
  D.getOlderSeries = function (sym, range) {
    sym = String(sym || '').toUpperCase();
    if (D.mode !== 'live') return Promise.resolve(null);
    var spec = SERIES_SPEC[range] || SERIES_SPEC['1Y'];
    return older(sym, spec.kind).then(function (st) { return st ? seriesResult(spec, st) : null; })
      .catch(function (e) { log('older series failed', sym, range, e); return null; });
  };
  /* 52-week range + latest volume from the same daily series (fills the overview "52W" box) */
  D.loadStats = function (sym) {
    sym = String(sym || '').toUpperCase();
    if (D.mode !== 'live') return Promise.resolve();
    return need(sym, 'D', 520).then(function (st) {
      var inst = D.INDICES.find(function (x) { return x.symbol === sym; }) ||
                 D.STOCKS.find(function (x) { return x.symbol === sym; }) || makeExtra(sym);
      if (!inst || !st.bars.length) return;
      var lastT = st.bars[st.bars.length - 1].time;
      var yr = st.bars.filter(function (b) { return b.time >= lastT - 365 * 86400; });
      inst.w52H = Math.max.apply(null, yr.map(function (b) { return b.high; }));
      inst.w52L = Math.min.apply(null, yr.map(function (b) { return b.low; }));
      var last = st.bars[st.bars.length - 1];
      if (!(inst.volume > 0) && last.volume > 0) inst.volume = last.volume;
    }).catch(function (e) { log('stats failed', e); });
  };

  /* ---- Chart page ---- */
  var SESSION_OPEN_MIN = 9 * 60 + 15, SESSION_CLOSE_MIN = 15 * 60 + 30;
  function aggregate(bars, stepMin) {                                // bars in IST-as-UTC; 30m / 1h on NSE session boundaries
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
  function tfSpec(tf) {                                              // chart timeframe -> store kind, initial count, derived step
    if (tf === '5m') return { kind: '5m', count: 600 };
    if (tf === '15m') return { kind: '5m', count: 1200, step: 15, deep: '15m' };
    if (tf === '30m') return { kind: '5m', count: 900, step: 30, deep: '30m' };
    if (tf === '1h') return { kind: '5m', count: 900, step: 60, deep: '1h' };
    if (tf === '1W') return { kind: 'W', count: 400 };
    if (tf === '1M') return { kind: 'M', count: 200 };
    return { kind: 'D', count: 600 };                                // 1D, 3M, 6M, 1Y, ALL
  }
  /* 15m / 30m / 1h follow the backend's retention pyramid (5m for the newest ~60 sessions, then stored 15m, 30m, 1h):
     the recent part is resampled from the 5m bars here, and once 5m runs out the older bands are paged in from the
     stored tiers (intraday/paginated?interval=<tf>&before=). `DEEP` holds those older bars. */
  var DEEP = {};
  function chartView(spec, st, sym) {
    var bars = st.bars, more = st.hasMore;
    if (spec.step) {
      var shifted = bars.map(function (b) { return Object.assign({}, b, { time: b.time + IST_S }); });
      bars = aggregate(shifted, spec.step).map(function (b) { b.time -= IST_S; return b; });
    } else bars = copy(bars);
    var dp = spec.deep && DEEP[candKey(sym, spec.deep)];
    if (dp && dp.bars.length) {
      var first = bars.length ? bars[0].time : Infinity;
      bars = dp.bars.filter(function (b) { return b.time < first; }).concat(bars);
    }
    if (spec.deep && !st.hasMore) more = !dp || dp.hasMore !== false;     // 5m exhausted: more only if the stored tiers may hold older bars
    return { candles: bars, hasMore: more };
  }
  function olderDeep(sym, spec, st) {                                // one more page from the stored 15m / 30m / 1h tier
    var key = candKey(sym, spec.deep), dp = DEEP[key] || (DEEP[key] = { bars: [], hasMore: true });
    var cur = chartView(spec, st, sym).candles;
    if (!dp.hasMore || !cur.length) return Promise.resolve();
    return fetchOlder(sym, spec.deep, cur[0].time, 400).then(function (r) {
      dp.bars = mergeBars(r.bars, dp.bars);
      if (!r.bars.length || !r.hasMore) dp.hasMore = false;
    }, function () { dp.hasMore = false; });
  }
  D.getChartCandles = function (sym, tf) {
    sym = String(sym || '').toUpperCase();
    var spec = tfSpec(tf);
    return need(sym, spec.kind, spec.count).then(function (st) { var v = chartView(spec, st, sym); v.backfilling = !!st.backfilling; return v; });
  };
  /* fetch the newest bars now (ignores the 20 s refresh timer): the chart page calls it while the server backfills a
     symbol nobody was subscribed to, so today's candles appear without a reload.
     Intraday re-reads intraday/paginated, NOT the intraday/since delta: only the full endpoint reports backfill_status,
     and the chart keeps re-polling only while that says "backfilling". The delta path used to clear the flag, so with
     the market closed (no lag check to fall back on) the catch-up gave up after its first 5 s retry and a repair that
     landed ~70 s later stayed invisible until a reload (CUPID, 2026-12-12). */
  D.refreshChartCandles = function (sym, tf) {
    sym = String(sym || '').toUpperCase();
    var spec = tfSpec(tf), key = candKey(sym, spec.kind);
    if (spec.kind !== '5m' && spec.kind !== '15m') {
      return candLoad(key).then(function (st) {
        if (st) { st.at = 0; st.backfilling = false; }
        return D.getChartCandles(sym, tf);
      });
    }
    var run = function () {
      return candLoad(key).then(function (st) {
        return fetchLatest(sym, spec.kind, spec.count).then(function (r) {
          if (st && st.bars.length) {                                  // keep older pages already loaded; newer copy of a bar wins
            st.bars = mergeBars(st.bars, r.bars);
            st.backfilling = r.backfilling;
            st.at = Date.now();
          } else {
            st = CAND[key] = { bars: r.bars, hasMore: r.hasMore, at: Date.now(), backfilling: r.backfilling };
          }
          candSaveSoon(key);
          return st;
        });
      });
    };
    var p = (CAND_Q[key] || Promise.resolve()).catch(function () {}).then(run);   // same per-key queue as need()
    CAND_Q[key] = p;
    return p.then(function (st) { var v = chartView(spec, st, sym); v.backfilling = !!st.backfilling; return v; });
  };
  D.getOlderChartCandles = function (sym, tf) {
    sym = String(sym || '').toUpperCase();
    var spec = tfSpec(tf);
    return older(sym, spec.kind).then(function (st) {
      if (spec.deep && st && !st.hasMore) return olderDeep(sym, spec, st).then(function () { return chartView(spec, st, sym); });
      return chartView(spec, st, sym);
    });
  };
  /* start the page's own chart request together with the rest of the boot (see startLive) */
  function prefetchCharts(here) {
    var m = /[?&](?:ticker|symbol)=([^&]+)/i.exec(global.location.search), sym = m ? decodeURIComponent(m[1]).toUpperCase() : '';
    var jobs = [];
    if (here === 'overview.html' && sym) { jobs.push(need(sym, 'D', 600)); }
    else if (here === 'chart.html') { jobs.push(need(sym || 'SBIN', 'D', 600)); }
    else if (here === '' || here === 'index.html') { jobs.push(need('NIFTY', 'D', 600)); }
    jobs.forEach(function (p) { p.catch(function () {}); });
  }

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
    if (D.mode === 'live') return D.searchNews(sym).then(function (l) { return l.slice(0, 12); }).catch(function () { return []; });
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


  /* ==========================================================
     PHASE 6 — shared market data layer (see API_AUDIT.md)
       D.swr(key, ttl, fn)        stale-while-revalidate, in-flight dedupe, back-off
       D.poll(name, fn, opts)     one scheduler: pauses when the tab is hidden, stops when the market is closed
       D.quotes(symbols)          ONE POST /api/live-prices for everything asked in the same tick (<=100 each)
       D.loadMovers / moversList  market movers (WebSocket push first, REST only when the socket is silent)
       D.SECTORS / sectorStocks   real sector indices + backend sector leaders
       D.breadth()                advance / decline counts
     ========================================================== */
  var swrMem = {};
  D.swr = function (key, ttl, fn) {
    var e = swrMem[key] || (swrMem[key] = {});
    if (e.data !== undefined && Date.now() - e.at < ttl) return Promise.resolve(e.data);
    if (e.p) return e.p;
    e.p = Promise.resolve().then(fn).then(function (d) {
      e.data = d; e.at = Date.now(); e.p = null; e.fails = 0; return d;
    }, function (err) {
      e.p = null; e.fails = (e.fails || 0) + 1;
      if (e.data !== undefined) { e.at = Date.now() - ttl + Math.min(60000, 2000 * Math.pow(2, e.fails)); return e.data; }   // serve stale, retry later
      throw err;
    });
    return e.p;
  };

  var pollers = {};
  D.stopPoll = function (name) {
    var p = pollers[name]; if (!p) return;
    p.stopped = true; clearTimeout(p.t);
    document.removeEventListener('visibilitychange', p.vis);
    delete pollers[name];
  };
  D.poll = function (name, fn, o) {
    if (pollers[name]) return function () { D.stopPoll(name); };
    o = Object.assign({ open: 30000, closed: 0 }, o || {});
    var p = pollers[name] = { t: null, last: 0, stopped: false };
    function interval() { return D.getMarketStatus().open ? o.open : o.closed; }
    function schedule() {
      clearTimeout(p.t);
      if (p.stopped) return;
      var iv = interval();
      if (!iv) { p.t = setTimeout(schedule, 60000); return; }       // market closed: no requests, just re-check the clock
      p.t = setTimeout(run, iv * (0.9 + Math.random() * 0.2));
    }
    function run() {
      if (p.stopped) return;
      if (document.hidden) { schedule(); return; }                   // hidden tab: no requests
      p.last = Date.now();
      Promise.resolve().then(fn).catch(function () {});
      schedule();
    }
    p.vis = function () {
      if (document.hidden || p.stopped) return;
      var iv = interval();
      if (iv && Date.now() - p.last > Math.min(iv, 15000)) run(); else schedule();
    };
    document.addEventListener('visibilitychange', p.vis);
    if (o.immediate === false) schedule(); else run();               // first run now (one fetch even when the market is closed)
    return function () { D.stopPoll(name); };
  };

  var qPending = {}, qTimer = null, qWaiters = [], qSeen = {};
  D.quotes = function (syms) {
    if (D.mode !== 'live') return Promise.resolve({});
    var now = Date.now();
    (syms || []).forEach(function (s) {
      s = String(s || '').toUpperCase();
      if (s && (!qSeen[s] || now - qSeen[s] > 3000)) qPending[s] = true;
    });
    return new Promise(function (res) {
      qWaiters.push(res);
      if (!qTimer) qTimer = setTimeout(flushQuotes, 30);
    });
  };
  function flushQuotes() {
    qTimer = null;
    var list = Object.keys(qPending), waiters = qWaiters;
    qPending = {}; qWaiters = [];
    if (!list.length) { waiters.forEach(function (r) { r({}); }); return; }
    var chunks = [];
    for (var i = 0; i < list.length; i += 100) chunks.push(list.slice(i, i + 100));
    Promise.all(chunks.map(function (ch) {
      return API.post('/api/live-prices', { tickers: ch }, { noCsrf: true, retries: 0 }).catch(function () { return {}; });
    })).then(function (parts) {
      var all = {};
      parts.forEach(function (p) { Object.assign(all, p); });
      Object.keys(all).forEach(function (k) {
        if (k.charAt(0) === '_' || !all[k] || typeof all[k] !== 'object') return;
        D._applyQuote(k, all[k]); qSeen[k] = Date.now();
      });
      waiters.forEach(function (r) { r(all); });
    });
  }

  /* ---- sectors ---- */
  var SECTOR_DEFS = [
    { id: 'Banking', name: 'Banking', ticker: 'BANKNIFTY', indexName: 'BANK NIFTY', weight: 'xl' },
    { id: 'IT', name: 'IT', ticker: 'NIFTY_IT', indexName: 'NIFTY IT', weight: 'tall' },
    { id: 'Auto', name: 'Auto', ticker: 'NIFTY_AUTO', indexName: 'NIFTY AUTO', weight: 'md' },
    { id: 'Pharma', name: 'Pharma', ticker: 'NIFTY_PHARMA', indexName: 'NIFTY PHARMA', weight: 'md' },
    { id: 'FMCG', name: 'FMCG', ticker: 'NIFTY_FMCG', indexName: 'NIFTY FMCG', weight: 'md' },
    { id: 'Metal', name: 'Metal', ticker: 'NIFTY_METAL', indexName: 'NIFTY METAL', weight: 'md' },
    { id: 'Energy', name: 'Energy', ticker: 'NIFTY_ENERGY', indexName: 'NIFTY ENERGY', weight: 'md' },
    { id: 'Media', name: 'Media', ticker: 'NIFTY_MEDIA', indexName: 'NIFTY MEDIA', weight: 'md' },
    // The backend's sector groups (sector_data.json) have no 'PSU Banks' / 'Financial Services' group, so these two
    // tiles carry their own member list (the index's main constituents); the movers are ranked from live quotes.
    { id: 'PSU Banks', name: 'PSU Banks', ticker: 'NIFTY_PSU_BANK', indexName: 'NIFTY PSU BANK', weight: 'md',
      members: ['SBIN', 'BANKBARODA', 'PNB', 'CANBK', 'UNIONBANK', 'INDIANB', 'BANKINDIA', 'IOB', 'CENTRALBK', 'UCOBANK', 'MAHABANK', 'PSB'] },
    { id: 'Realty', name: 'Realty', ticker: 'NIFTY_REALTY', indexName: 'NIFTY REALTY', weight: 'md' },
    { id: 'Fin. Services', name: 'Fin. Services', ticker: 'FINNIFTY', indexName: 'FIN NIFTY', weight: 'md',
      members: ['HDFCBANK', 'ICICIBANK', 'SBIN', 'AXISBANK', 'KOTAKBANK', 'BAJFINANCE', 'BAJAJFINSV', 'SHRIRAMFIN', 'HDFCLIFE', 'SBILIFE',
                'CHOLAFIN', 'ICICIGI', 'PFC', 'RECLTD', 'MUTHOOTFIN', 'SBICARD', 'ICICIPRULI', 'HDFCAMC', 'JIOFIN'] }
  ];
  var leaders = null, sectorsSeeded = false, seededConstituents = {};

  function initSectors() {
    D.SECTORS.length = 0;                                            // keep the array identity pages already hold
    SECTOR_DEFS.forEach(function (d) {
      var inst = D.INDICES.find(function (x) { return x.symbol === d.ticker; }) ||            // BANKNIFTY / FINNIFTY are already main indices
        (sectorInst[d.ticker] = { symbol: d.ticker, name: d.indexName, price: 0, prevClose: 0, kind: 'Index' });
      var s = { id: d.id, name: d.name, indexName: d.indexName, weight: d.weight, ticker: d.ticker };
      Object.defineProperty(s, 'pct', { enumerable: true, get: function () { return inst.prevClose > 0 ? ((inst.price - inst.prevClose) / inst.prevClose) * 100 : 0; } });
      D.SECTORS.push(s);
    });
  }
  D.refreshSectors = function () {
    var tickers = SECTOR_DEFS.map(function (d) { return d.ticker; });
    if (D.setWatch) D.setWatch('sectors', tickers);
    var socketUp = sectorsSeeded && D.feed && D.feed.isOpen() && D.feed.lastTickAt() && Date.now() - D.feed.lastTickAt() < 20000;
    sectorsSeeded = true;
    return Promise.all([
      socketUp ? Promise.resolve() : D.quotes(tickers),            // the socket already streams the sector indices
      D.swr('sector-leaders', 30000, function () { return API.get('/api/sector-leaders'); }).then(function (l) { leaders = Array.isArray(l) ? l : []; })
    ]);
  };
  function stockOf(sym, name) {
    sym = String(sym || '').toUpperCase();
    var inst = D.STOCKS.find(function (x) { return x.symbol === sym; }) || extras[sym] || makeExtra(sym);
    if (!inst) {
      inst = extras[sym] = { symbol: sym, name: name || sym, sector: '', cap: '', exchange: 'NSE', price: 0, prevClose: 0, volume: 0, avgVol: 0,
        pe: null, pb: null, roe: null, mcapCr: null, divYield: null, w52H: null, w52L: null, aiScore: null, rating: '', target: null, sl: null, _extra: true };
    }
    return inst;
  }
  /* constituents of a sector: the backend's own top stocks for it */
  D.sectorStocks = function (id) {
    if (D.mode !== 'live') return D.STOCKS.filter(function (s) { return s.sector === id; });
    var entry = (leaders || []).find(function (l) { return String(l.sector).toLowerCase() === String(id).toLowerCase(); });
    var def = SECTOR_DEFS.find(function (d) { return d.id === id; });
    if ((!entry || !entry.top5) && def && def.members) {             // no backend group: rank the tile's own members by today's move
      if (D.setWatch) D.setWatch('sector-stocks', def.members);
      if (!seededConstituents[id] || !(D.feed && D.feed.isOpen())) {
        seededConstituents[id] = true;
        D.swr('sq:' + id, 30000, function () { return D.quotes(def.members); }).catch(function () {});
      }
      return def.members.map(function (s) {
        var inst = stockOf(s);
        if (!(inst.price > 0) && D.INSTRUMENTS[s]) { inst.price = D.INSTRUMENTS[s].price; inst.prevClose = D.INSTRUMENTS[s].prevClose; }
        return inst;
      }).filter(function (inst) { return inst.price > 0; })
        .sort(function (a, b) { return Math.abs(D.pctChange(b)) - Math.abs(D.pctChange(a)); })
        .slice(0, 5);
    }
    if (!entry || !entry.top5) return [];
    var syms = entry.top5.map(function (t) { return t.symbol; });
    if (D.setWatch) D.setWatch('sector-stocks', syms);
    if (!seededConstituents[id] || !(D.feed && D.feed.isOpen())) {   // quote once; after that the socket delivers the ticks
      seededConstituents[id] = true;
      D.swr('sq:' + id, 30000, function () { return D.quotes(syms); }).catch(function () {});
    }
    return entry.top5.map(function (t) {
      var inst = stockOf(t.symbol);
      if (!(inst.price > 0) && D.INSTRUMENTS[t.symbol]) { inst.price = D.INSTRUMENTS[t.symbol].price; }
      if (!(inst.prevClose > 0) && inst.price > 0) inst.prevClose = inst.price / (1 + (t.change || 0) / 100);
      return inst;
    });
  };

  /* ---- movers ---- */
  var MOVERS = D.MOVERS = {};
  function parseMovers(raw) {
    function m(list) {
      return (list || []).map(function (x) {
        var inst = stockOf(x.ticker, x.name);
        applyLivePrice(inst, { current_price: x.current_price != null ? x.current_price : x.current, prev_close: x.prev_close, open: x.open, volume: x.volume });
        if (x.cap) inst.cap = x.cap.charAt(0).toUpperCase() + x.cap.slice(1);
        if (x.sector) inst.sector = x.sector;
        inst.volumeDisplay = x.volume_display || ''; inst.surge = x.vol_surge || 0;
        return inst;
      });
    }
    return { gainers: m(raw.gainers), losers: m(raw.losers), active: m(raw.most_active), shockers: m(raw.volume_shockers),
             adv: raw.advance_count || 0, dec: raw.decline_count || 0, at: Date.now() };
  }
  D._setMovers = function (cap, raw) {
    if (!raw || typeof raw !== 'object') return;
    cap = String(cap || 'all').toLowerCase();
    var mv = MOVERS[cap] = parseMovers(raw);
    if (D.setWatch) {                                                // only what the screen shows: the top of each list
      var top = [].concat(mv.gainers.slice(0, 8), mv.losers.slice(0, 8), mv.active.slice(0, 12), mv.shockers.slice(0, 5));
      D.setWatch('movers:' + cap, top.map(function (s) { return s.symbol; }));
    }
    return mv;
  };
  D.loadMovers = function (cap) {
    cap = String(cap || 'all').toLowerCase();
    return D.swr('movers:' + cap, 20000, function () {
      return API.get('/api/market-movers', cap === 'all' ? null : { cap: cap });
    }).then(function (raw) { if (!MOVERS[cap] || Date.now() - MOVERS[cap].at > 20000) D._setMovers(cap, raw); return MOVERS[cap]; });
  };
  D.moversList = function (kind, cap) {
    cap = cap == null ? 'ALL' : cap;
    if (D.mode !== 'live') {
      var pool = D.STOCKS.filter(function (s) { return cap === 'ALL' || s.cap === cap; });
      if (kind === 'gainers') return pool.slice().sort(function (a, b) { return D.pctChange(b) - D.pctChange(a); });
      if (kind === 'losers') return pool.slice().sort(function (a, b) { return D.pctChange(a) - D.pctChange(b); });
      return pool.slice().sort(function (a, b) { return b.volume - a.volume; });
    }
    var key = String(cap).toLowerCase(), mv = MOVERS[key];
    var open = D.getMarketStatus().open;
    if (!mv || (open && Date.now() - mv.at > 45000)) D.loadMovers(key).catch(function () {});   // WS push keeps 'all' fresh; REST for other caps
    if (!mv) return [];
    var by = function (f, dir) { return function (a, b) { return dir * (f(a) - f(b)); }; };
    if (kind === 'gainers') return mv.gainers.filter(function (s) { return D.pctChange(s) > 0; }).sort(by(D.pctChange, -1));
    if (kind === 'losers') return mv.losers.filter(function (s) { return D.pctChange(s) < 0; }).sort(by(D.pctChange, 1));
    if (kind === 'shockers') return (mv.shockers.length ? mv.shockers : mv.active).slice().sort(by(function (s) { return s.volume || 0; }, -1));
    return mv.active.slice().sort(by(function (s) { return s.volume || 0; }, -1));
  };
  D.breadth = function () {
    if (D.mode !== 'live') {
      var adv = D.STOCKS.filter(function (s) { return D.pctChange(s) >= 0; }).length;
      return { adv: adv, dec: D.STOCKS.length - adv, total: D.STOCKS.length };
    }
    var mv = MOVERS.all;
    return mv ? { adv: mv.adv, dec: mv.dec, total: mv.adv + mv.dec } : { adv: 0, dec: 0, total: 0 };
  };

  /* what each page needs loaded before it first paints (everything else loads lazily) */
  var NEEDS = {
    'index.html': ['movers', 'sectors', 'news'], '': ['movers', 'sectors', 'news'], 'news.html': ['news'], 'watchlist.html': [],
    'stocks.html': ['stocks'], 'overview.html': ['movers'], 'chart.html': ['movers']
  };
  D.use = function (what) {                                          // pages / widgets can ask for more
    if (D.mode !== 'live') return;
    if (what === 'movers') {
      D.poll('movers', function () {
        var f = D.feed; if (f && f.isOpen()) return;                  // the socket pushes movers every 30 s
        return D.loadMovers('all');
      }, { open: 30000, closed: 0 });
    } else if (what === 'sectors') {
      D.poll('sectors', D.refreshSectors, { open: 30000, closed: 0 });
    } else if (what === 'news') {
      D.poll('news', D.loadMarketNews, { open: 120000, closed: 600000 });   // headlines keep coming after the bell, so a slow refresh instead of none
    }
  };
  hydrators.push(function () {
    var page = (global.location.pathname.split('/').pop() || '').toLowerCase();
    var needs = NEEDS[page] || [];
    var jobs = [];
    if (needs.indexOf('sectors') >= 0) jobs.push(D.refreshSectors());
    if (needs.indexOf('movers') >= 0) jobs.push(D.loadMovers('all'));
    if (needs.indexOf('news') >= 0) jobs.push(D.loadMarketNews());
    return Promise.all(jobs.map(function (j) { return j.catch(function () {}); })).then(function () {
      needs.forEach(function (n) { D.use(n); });
    });
  });


  /* ==========================================================
     PHASE 7 — authentication (window.LEVERAGE_DATA.auth)
     Same calls in both modes: live talks to /api/auth/*, mock simulates success.
       auth.refresh()                 who am I? (GET /api/auth/me — only when this browser has signed in before)
       auth.login(email, password)    -> user      (HttpOnly session cookie is set by the server)
       auth.register(name, email, pw) -> {message}
       auth.verifyEmail({otp|token})  -> {user}    (the server signs the device in)
       auth.resend(email) / forgot(email) / reset(token, newPassword) / logout()
       auth.passwordProblem(pw)       -> '' or the rule that is broken (same rules as the server)
       auth.errorText(err)            -> readable message
     The cookie is HttpOnly, so JS never sees the session; a non-secret marker in localStorage only
     tells us whether it is worth asking /api/auth/me (guests make no request and see no 401).
     ========================================================== */
  var GUEST = { name: 'Guest', email: '', loggedIn: false };
  var MARK = 'lv_session';
  function setMark(on) { try { if (on) global.localStorage.setItem(MARK, '1'); else global.localStorage.removeItem(MARK); } catch (e) {} }
  function hasMark() { try { return global.localStorage.getItem(MARK) === '1'; } catch (e) { return false; } }
  function toUser(u) {
    return { name: u.full_name || String(u.email || '').split('@')[0], email: u.email, loggedIn: true,
             id: u.user_id, balance: Number(u.virtual_balance) || 0, verified: u.is_verified !== false,
             createdAt: u.created_at || null };
  }
  function errorText(e) {
    if (e && typeof e.detail === 'string' && e.detail) return e.detail;
    if (e && e.status === 0) return 'Cannot reach the server. Check your connection and try again.';
    if (e && e.status === 429) return 'Too many attempts. Please wait a while and try again.';
    return 'Something went wrong. Please try again.';
  }
  function passwordProblem(pw) {
    pw = String(pw || '');
    if (pw.length < 12) return 'Password must be at least 12 characters long.';
    if (!/[A-Z]/.test(pw)) return 'Password needs at least one uppercase letter.';
    if (!/[a-z]/.test(pw)) return 'Password needs at least one lowercase letter.';
    if (!/[0-9]/.test(pw)) return 'Password needs at least one number.';
    if (!/[!@#$%^&*(),.?":{}|<>]/.test(pw)) return 'Password needs at least one special character (! @ # $ % ^ & * ( ) , . ? " : { } | < >).';
    return '';
  }
  function changed() { try { global.dispatchEvent(new CustomEvent('leverage:auth', { detail: D.getUser() })); } catch (e) {} }

  if (D.mode === 'live') {
    var sessionUser = GUEST;
    D.getUser = function () { return sessionUser; };
    D.setUser = function (u) { sessionUser = u && u.loggedIn ? u : GUEST; changed(); };
    D.getBalance = function () { return sessionUser.loggedIn ? sessionUser.balance : 0; };
    D.auth = {
      passwordProblem: passwordProblem, errorText: errorText,
      refresh: function () {
        if (!hasMark()) { sessionUser = GUEST; return Promise.resolve(GUEST); }
        return API.get('/api/auth/me', null, { retries: 0, timeout: 8000 }).then(function (u) {
          sessionUser = toUser(u); changed(); return sessionUser;
        }, function (e) {
          if (e.status === 401 || e.status === 403) { setMark(false); sessionUser = GUEST; changed(); }   // session expired / invalid
          return sessionUser;                                                                            // network error: keep what we had
        });
      },
      login: function (email, password) {
        return API.post('/api/auth/login', { email: String(email).trim(), password: password }).then(function (r) {
          setMark(true); sessionUser = toUser(r.user); changed(); return sessionUser;
        });
      },
      register: function (name, email, password) {
        return API.post('/api/auth/register', { email: String(email).trim(), password: password, full_name: String(name || '').trim() || null });
      },
      verifyEmail: function (body) {
        return API.post('/api/auth/verify-email', body).then(function (r) {
          if (r && r.user) { setMark(true); sessionUser = toUser(r.user); changed(); }
          return r;
        });
      },
      resend: function (email) { return API.post('/api/auth/resend-verification', { email: String(email).trim() }); },
      forgot: function (email) { return API.post('/api/auth/forgot-password', { email: String(email).trim() }); },
      reset: function (token, newPassword) { return API.post('/api/auth/reset-password', { token: token, new_password: newPassword }); },
      logout: function () {
        return API.post('/api/auth/logout', {}, { noCsrf: true, retries: 0 }).catch(function () {}).then(function () {
          setMark(false); sessionUser = GUEST; changed();
        });
      },
      updateProfile: function (fullName) {
        return API.patch('/api/auth/me', { full_name: String(fullName || '').trim() }).then(function (u) {
          sessionUser = toUser(u);
          changed();
          return sessionUser;
        });
      },
      changePassword: function (currentPassword, newPassword) {
        return API.post('/api/auth/change-password', { current_password: currentPassword, new_password: newPassword });
      },
      deleteAccount: function (password) {
        return API.post('/api/auth/delete-account', { password: password }).then(function (r) {
          setMark(false);
          sessionUser = GUEST;
          changed();
          return r;
        });
      }
    };
    // a protected call came back 401 while we thought we were signed in -> the session is gone
    global.addEventListener('leverage:unauthorized', function (ev) {
      var path = (ev.detail && ev.detail.path) || '';
      if (path.indexOf('/api/auth/') === 0 || !sessionUser.loggedIn) return;
      setMark(false); sessionUser = GUEST; changed();
    });
  } else {
    var ok = function (v) { return Promise.resolve(v); };
    D.auth = {
      passwordProblem: function () { return ''; }, errorText: errorText,
      refresh: function () { return ok(D.getUser()); },
      login: function (email) { D.setUser({ name: 'Sohan Chaudhari', email: email, loggedIn: true }); return ok(D.getUser()); },
      register: function () { return ok({ message: 'User registered. Please verify your email.' }); },
      verifyEmail: function () { return ok({ verified: true }); },
      resend: function () { return ok({ message: 'A new verification code has been sent to your email.' }); },
      forgot: function () { return ok({ message: 'If that email is registered, a reset link has been sent.' }); },
      reset: function () { return ok({ message: 'Password updated successfully.' }); },
      logout: function () { D.setUser({ name: 'Guest', email: '', loggedIn: false }); return ok(); },
      updateProfile: function (fullName) {
        var name = String(fullName || '').trim();
        if (!name) return Promise.reject(new Error('Full name cannot be empty.'));
        var cur = D.getUser() || {};
        D.setUser({ name: name, email: cur.email || 'sohan@leveragx.tech', loggedIn: true, verified: true, createdAt: cur.createdAt || null });
        return ok(D.getUser());
      },
      changePassword: function (currentPassword, newPassword) {
        if (!currentPassword || !newPassword) return Promise.reject(new Error('Enter both your current and new password.'));
        if (currentPassword === newPassword) return Promise.reject(new Error('New password must be different from your current password.'));
        if (String(newPassword).length < 8) return Promise.reject(new Error('Use at least 8 characters for the new password.'));
        return ok({ message: 'Password updated successfully.' });
      },
      deleteAccount: function (password) {
        if (!String(password || '').trim()) return Promise.reject(new Error('Enter your password to confirm account deletion.'));
        D.setUser({ name: 'Guest', email: '', loggedIn: false });
        return ok({ message: 'Account deleted permanently.' });
      }
    };
  }


  /* ==========================================================
     PHASE 8 — watchlist, positions, paper orders
       D.getWatchlist() / D.toggleWatchlist(sym)       guests: kept in this browser; signed in: /api/watchlist
       D.getPositions() / getHistory() / getSummary()  cached from /api/portfolio/*  (refreshed on login, every 30 s while the market is open,
                                                       and instantly when the server pushes an order fill over /ws/user)
       D.orders.place(o) / close(id) / setLevels(id, sl, tp)   -> Promise<{ok, ...}>   (same shape in mock mode)
       D.orders.place({ type: 'LIMIT', limit })                -> { ok, pending: true, limit, reserved } when it waits for its price,
                                                                  { ok, limitFilled: true, price } when it was already marketable
       D.orders.pending() / cancel(id)                         pending limit orders live on the server (funds reserved, filled by the
                                                                  engine even with every tab closed, expired at 15:30 IST)
       D.getPendingOrders() / getPendingInfo() / limitOrdersSupported()   cached; 'leverage:orders' fires when the list changes
     The server is the authority: it uses its own market price for entry and exit, deducts the full order value, and only
     trades while NSE is open. The browser never sets a price (a limit price only decides WHEN the order fills).
     ========================================================== */
  var upSym = function (s) { return String(s || '').toUpperCase(); };
  function toastMsg(title, text, tone) { try { if (global.LEVERAGE_UI) global.LEVERAGE_UI.toast(title, text, tone || 'info'); } catch (e) {} }
  var MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  function fmtWhen(iso) {                                            // server times are IST wall clock
    var m = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})/.exec(String(iso || ''));
    if (!m) return '';
    var today = new Date(Date.now() + 19800000).toISOString().slice(0, 10);
    var day = m[1] + '-' + m[2] + '-' + m[3];
    var yest = new Date(Date.now() + 19800000 - 86400000).toISOString().slice(0, 10);
    var when = day === today ? 'Today' : day === yest ? 'Yesterday' : (+m[3]) + ' ' + MONTHS[+m[2] - 1];
    return when + ' ' + m[4] + ':' + m[5] + ' IST';
  }
  function uuid() {
    try { if (global.crypto && global.crypto.randomUUID) return global.crypto.randomUUID(); } catch (e) {}
    return 'o-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10);
  }

  /* ---- mock mode: same Promise API over the demo engine ---- */
  D.orders = {
    place: function (o) { return Promise.resolve(D.placeOrder(o)); },
    close: function (id) { var r = D.closePosition(id); return Promise.resolve(r ? { ok: true, pnl: r.pnl } : { ok: false, error: 'Position not found.' }); },
    setLevels: function (id, sl, tp) { return Promise.resolve(D.updatePositionLevels(id, sl, tp)); },
    pending: function () { return Promise.resolve({ ok: true, orders: [] }); },               // demo limit orders fill at once: nothing ever waits
    setOrderLevels: function () { return Promise.resolve({ ok: false, error: 'There are no pending orders in demo mode.' }); },
    cancel: function () { return Promise.resolve({ ok: false, error: 'There are no pending orders in demo mode.' }); }
  };
  D.getPendingOrders = function () { return []; };
  D.getPendingInfo = function () { return { max: 0, reserved: 0 }; };
  D.limitOrdersSupported = function () { return true; };             // the demo engine fills a limit order at its limit price right away
  D.getSummary = function () { return null; };
  D.trading = { hydrate: function () { return Promise.resolve(); }, refresh: function () { return Promise.resolve(); } };

  if (D.mode === 'live') {
    var WL_DEFAULT = ['RELIANCE', 'TCS', 'HDFCBANK', 'INFY', 'ICICIBANK'];
    var wl = [], posList = [], histList = [], summary = null;

    /* ---- watchlist ---- */
    function guestWl() {
      try { var v = JSON.parse(global.localStorage.getItem('lv_guest_wl') || 'null'); if (Array.isArray(v)) return v; } catch (e) {}
      return WL_DEFAULT.slice();
    }
    function saveGuestWl() { try { global.localStorage.setItem('lv_guest_wl', JSON.stringify(wl)); } catch (e) {} }
    function warmSymbols(list, scope) {
      list = (list || []).map(upSym).filter(Boolean);
      if (D.setWatch) D.setWatch(scope || 'misc', list);
      return list.length ? D.quotes(list) : Promise.resolve();
    }
    D.getWatchlist = function () { return wl; };
    D.toggleWatchlist = function (symbol) {
      var s = upSym(symbol), idx = wl.indexOf(s), adding = idx < 0;
      if (adding) wl.unshift(s); else wl.splice(idx, 1);
      if (D.getUser().loggedIn) {
        var req = adding ? API.post('/api/watchlist/add?ticker=' + encodeURIComponent(s)) : API.del('/api/watchlist/remove', { ticker: s });
        req.catch(function (e) {
          if (adding && e.status === 400) return;                    // already in the list on the server: nothing to undo
          if (!adding && e.status === 404) return;
          var i = wl.indexOf(s);                                     // anything else: put the list back as it was
          if (adding && i >= 0) wl.splice(i, 1); else if (!adding && i < 0) wl.unshift(s);
          toastMsg('Watchlist not updated', D.auth.errorText(e), 'error');
        });
      } else saveGuestWl();
      warmSymbols(wl, 'watchlist');                                  // the socket follows the list as it changes
      return adding;
    };
    function hydrateWatchlist() {
      if (!D.getUser().loggedIn) { wl.length = 0; guestWl().forEach(function (s) { wl.push(s); }); return warmSymbols(wl, 'watchlist'); }
      return API.get('/api/watchlist', null, { retries: 1 }).then(function (r) {
        wl.length = 0;
        ((r && r.watchlist) || []).forEach(function (i) { wl.push(upSym(i.ticker)); });
        return warmSymbols(wl, 'watchlist');
      }).catch(function (e) { log('watchlist failed', e); });
    }

    /* ---- positions ---- */
    function mapPos(p) {
      return { id: String(p.id), symbol: upSym(p.ticker), name: p.stock_name || p.ticker, side: p.position_type, qty: p.quantity, entry: p.entry_price,
               sl: p.stop_loss, tp: p.take_profit, time: fmtWhen(p.created_at), invested: p.total_investment, tpEdits: p.tp_edit_count || 0, slEdits: p.sl_edit_count || 0,
               // Index option contracts (bought/sold on the Options page): priced by the server via /api/portfolio/option-marks.
               isOption: p.instrument === 'OPTION', mark: Number(p.current_price) || null };
    }
    var optMarks = {};                                                  // option contract -> current premium (server-side price)
    var optTimer = null;
    function pollOptionMarks() {
      if (!posList.some(function (p) { return p.isOption; })) { if (optTimer) { clearInterval(optTimer); optTimer = null; } return; }
      if (!optTimer) optTimer = setInterval(function () { if (document.visibilityState !== 'hidden') loadOptionMarks(); }, 10000);
      loadOptionMarks();
    }
    function loadOptionMarks() {
      return API.get('/api/portfolio/option-marks', null, { retries: 0 }).then(function (m) {
        if (m && typeof m === 'object') Object.keys(m).forEach(function (k) { var v = Number(m[k]); if (v > 0) optMarks[upSym(k)] = v; });
      }, function (e) { log('option marks failed', e); });
    }
    function mapHist(h) {
      return { id: 'h' + h.id, symbol: upSym(h.ticker), side: h.position_type, qty: h.quantity, entry: h.entry_price, exit: h.closing_price,
               pnl: Number(h.realized_pnl) || 0, closedAt: fmtWhen(h.closed_at), reason: h.exit_reason || h.close_type || '' };
    }
    D.getPositions = function () { return posList; };
    D.getHistory = function () { return histList; };
    D.getSummary = function () { return summary; };
    D.getPositionPnl = function (pos) {
      var inst = pos.isOption ? null : D.findInstrument(pos.symbol);
      var cmp = pos.isOption ? (optMarks[pos.symbol] || pos.mark || pos.entry) : (inst && inst.price > 0 ? inst.price : pos.entry);
      var diff = pos.side === 'SHORT' ? (pos.entry - cmp) : (cmp - pos.entry);
      return { cmp: cmp, pnl: diff * pos.qty, pct: pos.entry > 0 ? (diff / pos.entry) * 100 : 0 };
    };
    D.getTotalUnrealizedPnl = function () { return posList.reduce(function (sum, p) { return sum + D.getPositionPnl(p).pnl; }, 0); };
    D.getAutoExecute = function () { return true; };                 // TP / SL orders are executed by the server
    D.setAutoExecute = function () {};

    function fireChange() { try { global.dispatchEvent(new CustomEvent('leverage:auth', { detail: D.getUser() })); } catch (e) {} }
    function setBalance(b) {
      var u = D.getUser();
      if (u.loggedIn && isFinite(Number(b))) { u.balance = Number(b); fireChange(); }
    }

    /* ---- pending limit orders ----
       They live on the server (reserved funds, filled by the engine, expired at 15:30 IST), so they fill with every tab closed.
       limitSupport stays null until the server has answered once: GET /api/trade/pending-orders is also the probe, and the Limit button
       is only offered when it succeeded (a server without limit orders would ignore order_type and fill at market). */
    var pendList = [], pendInfo = { max: 20, reserved: 0 }, limitSupport = null;
    function mapPending(o) {
      return { id: String(o.id), symbol: upSym(o.ticker), name: o.stock_name || o.ticker, side: o.position_type, qty: o.quantity, limit: o.limit_price,
               sl: o.stop_loss, tp: o.take_profit, reserved: Number(o.reserved) || 0, time: fmtWhen(o.created_at), expiresAt: o.expires_at };
    }
    function fireOrders() { try { global.dispatchEvent(new CustomEvent('leverage:orders', { detail: pendList })); } catch (e) {} }
    function clearPending() {
      var had = pendList.length > 0 || limitSupport !== null;
      pendList.length = 0; pendInfo = { max: 20, reserved: 0 }; limitSupport = null;
      return had;
    }
    D.getPendingOrders = function () { return pendList; };
    D.getPendingInfo = function () { return pendInfo; };
    D.limitOrdersSupported = function () { return limitSupport === true && D.getUser().loggedIn; };
    function loadPending() {
      if (!D.getUser().loggedIn) { if (clearPending()) fireOrders(); return Promise.resolve({ ok: true, orders: pendList }); }
      return API.get('/api/trade/pending-orders', null, { retries: 1 }).then(function (r) {
        var was = limitSupport;
        if (!r || !Array.isArray(r.orders)) {                         // not our API (an older server answers with a page or an error)
          limitSupport = false; pendList.length = 0;
          if (was !== false) fireOrders();
          return { ok: false, unsupported: true };
        }
        limitSupport = true;
        var next = r.orders.map(mapPending), changed = was !== true || JSON.stringify(next) !== JSON.stringify(pendList);
        pendList.length = 0; next.forEach(function (o) { pendList.push(o); });
        pendInfo = { max: Number(r.max_pending) || 20, reserved: Number(r.reserved) || 0 };
        var warm = warmSymbols(pendList.map(function (o) { return o.symbol; }), 'pending');      // live prices for "how far from filling"
        if (warm && warm.catch) warm.catch(function () {});
        if (changed) fireOrders();
        return { ok: true, orders: pendList };
      }, function (e) {
        if (e.status === 404 || e.status === 405) {                  // this server has no limit orders: hide the Limit button
          var was = limitSupport; limitSupport = false; pendList.length = 0;
          if (was !== false) fireOrders();
          return { ok: false, unsupported: true };
        }
        return { ok: false, error: D.auth.errorText(e), status: e.status };     // offline / 401 / 5xx: keep what we have
      });
    }

    var refreshing = null;
    D.trading.refresh = function (full) {
      if (!D.getUser().loggedIn) { posList.length = 0; histList.length = 0; summary = null; if (clearPending()) fireOrders(); return Promise.resolve(); }
      if (refreshing) return refreshing;
      var jobs = [API.get('/api/portfolio/open-positions', null, { retries: 1 }).then(function (r) {
        posList.length = 0; (r || []).forEach(function (p) { posList.push(mapPos(p)); });
        pollOptionMarks();
        return warmSymbols(posList.filter(function (p) { return !p.isOption; }).map(function (p) { return p.symbol; }), 'positions');
      }), loadPending()];
      if (full) {
        jobs.push(API.get('/api/portfolio/closed-positions', { page: 1, limit: 50 }, { retries: 1 }).then(function (r) {
          histList.length = 0; (r || []).forEach(function (h) { histList.push(mapHist(h)); });
        }));
        jobs.push(API.get('/api/portfolio/summary', null, { retries: 1 }).then(function (s) { summary = s; if (s) setBalance(s.balance); }));
      }
      refreshing = Promise.all(jobs.map(function (j) { return j.catch(function (e) { log('portfolio refresh failed', e); }); })).then(function () { refreshing = null; });
      return refreshing;
    };
    D.trading.hydrate = function () {
      var page = (global.location.pathname.split('/').pop() || '').toLowerCase();
      return Promise.all([hydrateWatchlist(), D.trading.refresh(page === 'portfolio.html')]).then(function () {
        return D.wantsFolders && D.wantsFolders() ? D.hydrateFolders() : null;
      });
    };
    D.trading.onFill = function (d) {                                 // the server changed something (TP / SL closed a position, a limit order filled or expired): sync balance + lists
      if (d && d.new_balance != null) setBalance(d.new_balance);
      return D.trading.refresh(true);
    };
    D.trading.poll = function () {                                    // one poll for everything a signed-in page shows
      var page = (global.location.pathname.split('/').pop() || '').toLowerCase();
      D.poll('portfolio', function () { return D.trading.refresh(page === 'portfolio.html'); }, { open: 300000, closed: 0, immediate: false });   // fills also arrive instantly over /ws/user
    };
    var lastLoggedIn = null, tradingBooted = false;
    global.addEventListener('leverage:auth', function () {            // login / logout without a page reload (ignored while booting)
      if (!tradingBooted) return;
      var li = D.getUser().loggedIn;
      if (li !== lastLoggedIn) { lastLoggedIn = li; D.trading.hydrate(); }
    });
    hydrators.push(function () {
      lastLoggedIn = D.getUser().loggedIn; tradingBooted = true;
      D.trading.poll();
      return D.trading.hydrate();
    });

    /* ---- orders ---- */
    function needLogin() { return { ok: false, needsLogin: true, error: 'Please sign in to trade.' }; }
    D.orders = {
      place: function (o) {
        if (!D.getUser().loggedIn) return Promise.resolve(needLogin());
        var sym = upSym(o.symbol), inst = D.findInstrument(sym), qty = Math.max(1, parseInt(o.qty || 1, 10));
        var limit = Number(o.limit), isLimit = String(o.type || '').toUpperCase() === 'LIMIT';
        if (isLimit && !(limit > 0)) return Promise.resolve({ ok: false, error: 'Enter a limit price above 0.' });
        if (isLimit && !D.limitOrdersSupported()) return Promise.resolve({ ok: false, error: 'Limit orders are not available right now. Place a market order instead.' });
        var body = { ticker: sym, position_type: o.side === 'SELL' ? 'SHORT' : 'LONG', quantity: qty,
                     entry_price: inst && inst.price > 0 ? inst.price : 1,          // the server ignores this and uses its own market price
                     take_profit: Number(o.tp) > 0 ? Number(o.tp) : null, stop_loss: Number(o.sl) > 0 ? Number(o.sl) : null,
                     client_order_id: o.clientOrderId || uuid() };
        if (isLimit) { body.order_type = 'LIMIT'; body.limit_price = limit; }       // a market order is sent exactly as before
        return API.post('/api/trade/place-order', body, { retries: 0, timeout: 20000 }).then(function (r) {
          setBalance(r && r.balance);
          return D.trading.refresh(true).then(function () {
            var dup = !!(r && r.is_duplicate);
            if (isLimit && r && r.is_pending) {                          // queued: funds reserved, waiting for the price (it also shows under "Pending orders")
              return { ok: true, pending: true, limit: limit, reserved: Number(r.reserved) || 0, symbol: sym, qty: qty, duplicate: dup, message: r.message, orderId: r.order_id };
            }
            var p = posList.find(function (x) { return x.id === String(r && r.position_id); });
            return { ok: true, limitFilled: isLimit, price: p ? p.entry : (r && Number(r.execution_price)) || (inst && inst.price) || 0, symbol: sym, qty: qty,
                     duplicate: dup, message: r && r.message, asMarket: isLimit && !!r && r.order_type !== 'LIMIT' };   // asMarket: a server that does not know limit orders filled it at market
          });
        }, function (e) { return { ok: false, error: D.auth.errorText(e), status: e.status }; });
      },
      pending: function () { return loadPending(); },
      /* move the target / stop of a pending limit order (null = leave that one as it is); the server applies the same rules as for an open position */
      setOrderLevels: function (id, sl, tp) {
        if (!D.getUser().loggedIn) return Promise.resolve(needLogin());
        var body = { order_id: Number(id) };
        if (sl != null) body.stop_loss = Number(sl);
        if (tp != null) body.take_profit = Number(tp);
        return API.post('/api/trade/amend-order', body, { retries: 0, timeout: 20000 }).then(function () {
          return D.trading.refresh().then(function () { return { ok: true }; });
        }, function (e) {
          if (e.status === 404) return D.trading.refresh(true).then(function () { return { ok: false, gone: true, status: 404, error: 'That order is no longer pending: it may have just filled.' }; });
          return { ok: false, error: D.auth.errorText(e), status: e.status };
        });
      },
      cancel: function (id) {
        if (!D.getUser().loggedIn) return Promise.resolve(needLogin());
        return API.post('/api/trade/cancel-order', { order_id: Number(id) }, { retries: 0, timeout: 20000 }).then(function (r) {
          setBalance(r && (r.balance != null ? r.balance : r.virtual_balance));
          return D.trading.refresh().then(function () { return { ok: true, refunded: Number(r && r.refunded) || 0 }; });
        }, function (e) {
          if (e.status === 404) {                                        // already filled / cancelled / expired: show the list as it is now
            return D.trading.refresh(true).then(function () { return { ok: false, gone: true, status: 404, error: 'That order is no longer pending: it may have just filled.' }; });
          }
          return { ok: false, error: D.auth.errorText(e), status: e.status };
        });
      },
      close: function (id) {
        if (!D.getUser().loggedIn) return Promise.resolve(needLogin());
        var p = posList.find(function (x) { return x.id === String(id); });
        if (!p) return Promise.resolve({ ok: false, error: 'Position not found.' });
        var inst = D.findInstrument(p.symbol);
        return API.post('/api/trade/close-position', { position_id: Number(p.id), closing_price: inst && inst.price > 0 ? inst.price : p.entry }, { retries: 0, timeout: 20000 }).then(function (r) {
          setBalance(r && (r.balance != null ? r.balance : r.virtual_balance));
          return D.trading.refresh(true).then(function () { return { ok: true, pnl: Number(r && r.realized_pnl) || 0 }; });
        }, function (e) { return { ok: false, error: D.auth.errorText(e), status: e.status }; });
      },
      setLevels: function (id, sl, tp) {
        if (!D.getUser().loggedIn) return Promise.resolve(needLogin());
        var p = posList.find(function (x) { return x.id === String(id); });
        if (!p) return Promise.resolve({ ok: false, error: 'Position not found.' });
        sl = Number(sl); tp = Number(tp);
        if (!(sl > 0) || !(tp > 0)) return Promise.resolve({ ok: false, error: 'Enter a stop-loss and a target above 0.' });
        return API.post('/api/trade/set-limits', { position_id: Number(p.id), take_profit: tp, stop_loss: sl }, { retries: 0 }).then(function () {
          return D.trading.refresh().then(function () {
            var np = posList.find(function (x) { return x.id === String(id); }) || p;
            return { ok: true, position: np };
          });
        }, function (e) { return { ok: false, error: D.auth.errorText(e), status: e.status }; });
      }
    };
  }


  /* ==========================================================
     PHASE 9 — news. Source: the News Sentiment service (port 8003, model-scored headlines with a confidence) through the
     backend's /api/scanx/news/fast/<ticker|market> proxy; when it is down / slow / empty the backend's own ScanX search
     (/api/news/search/<query>) is used. Free-text searches (spaces etc.) go straight to /api/news/search.
       D.searchNews(q)      Promise<items>   q = 'market' | a ticker | any keyword (2-min cache, shared by every page)
       D.loadMarketNews()   refreshes D.NEWS_ITEMS in place (dashboard "Top News" + the News page read that array)
       D.marketMood()       Promise<{label, score, summary}>  from /api/scanx/news/market-sentiment
       D.newsById(id)       any item seen so far
     Items keep the demo shape { id, title, ticker, category, sentiment, score, time, summary, body } so the pages need no new markup.
     title / body are HTML-escaped here: headlines come from the open web.
     ========================================================== */
  var newsIndex = {};
  function escHtml(x) { return String(x == null ? '' : x).replace(/[<>&"']/g, function (c) { return { '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function hashId(s) { var h = 5381; for (var i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0; return (h >>> 0).toString(36); }
  function newsCategory(a, ticker) {
    if (/earnings|results|profit|net loss|quarter|\bq[1-4]\b|revenue|dividend|ebitda|margin/i.test(a.title || '')) return 'Earnings';
    return !ticker || ticker === 'MARKET' ? 'Markets' : 'News';
  }
  /* feeds send some text already HTML-encoded (&#39; &amp; ...): decode once, escHtml() encodes again for display */
  function decodeEntities(x) {
    return String(x == null ? '' : x).replace(/&nbsp;/g, ' ').replace(/&#39;|&apos;/g, "'").replace(/&quot;/g, '"')
      .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
  }
  /* News Sentiment excerpts end in "&nbsp;&nbsp;Publisher": take the publisher, keep the text, drop the entities */
  function cleanExcerpt(a) {
    var x = String(a.excerpt || '').replace(/&nbsp;/g, '\u00a0');
    var m = /^(.*?)\u00a0\u00a0+\s*([^\u00a0]{2,60})\s*$/.exec(x), pub = '';
    if (m) { x = m[1]; pub = m[2].trim(); }
    x = decodeEntities(x).replace(/\u00a0/g, ' ').trim();
    return { text: x, publisher: pub };
  }
  function mapNews(a, fallbackTicker) {
    var ticker = upSym(a.ticker || fallbackTicker || 'MARKET');
    var ex = cleanExcerpt(a), src = ex.publisher || a.source || '';
    var raw = a.sentiment && a.sentiment.label ? String(a.sentiment.label) : 'Neutral';
    var label = raw.charAt(0).toUpperCase() + raw.slice(1).toLowerCase();
    var sc = a.sentiment && Number(a.sentiment.sentiment_score);
    var url = /^https?:\/\//.test(a.url || '') ? a.url : '';
    var when = Date.parse(a.published_at);
    var item = {
      id: 'n-' + hashId(String(a.url || '') + String(a.title || '')),
      title: escHtml(decodeEntities(a.title)), ticker: ticker, category: newsCategory(a, ticker), sentiment: label,
      score: isFinite(sc) ? Math.max(0, Math.min(100, Math.round(50 + 50 * sc))) : 50,
      time: ago(a.published_at) || '', ts: isFinite(when) ? when : 0,
      summary: src ? 'via ' + escHtml(src) : '',
      confidence: a.sentiment && isFinite(Number(a.sentiment.confidence)) ? Number(a.sentiment.confidence) : null,
      provider: a._provider || '',
      url: url, source: src
    };
    /* The feeds carry the headline only (no article text), so the opened view is a brief: the excerpt when it says more than the
       headline, the model's reading, the source, and the link to the publisher's full story. */
    var exText = ex.text.replace(/\s*scanx\.trade\s*$/i, '').trim();
    var sameAsTitle = !exText || exText.toLowerCase().replace(/\W+/g, '') === decodeEntities(a.title).toLowerCase().replace(/\W+/g, '');
    function cell(k, v) { return '<div>' + k + '<b>' + v + '</b></div>'; }
    item.body = (sameAsTitle ? '' : '<p>' + escHtml(exText) + '</p>') +
      '<div class="news-brief">' + cell('Sentiment', escHtml(label)) + cell('Score', item.score + '%') +
        (item.confidence != null ? cell('Model confidence', Math.round(item.confidence * 100) + '%') : '') +
        (src ? cell('Source', escHtml(src)) : '') + '</div>' +
      (url ? '<p><a href="' + escHtml(url) + '" target="_blank" rel="noopener noreferrer">Read the full story \u2197</a></p>' : '');
    newsIndex[item.id] = item;
    return item;
  }
  D.newsById = function (id) { return newsIndex[id] || D.NEWS_ITEMS.find(function (x) { return x.id === id; }); };
  D.searchNews = function (q) {
    q = String(q || '').trim();
    if (D.mode !== 'live') {
      var lq = q.toLowerCase();
      return Promise.resolve(!lq ? D.NEWS_ITEMS.slice() : D.NEWS_ITEMS.filter(function (n) {
        return n.title.toLowerCase().indexOf(lq) >= 0 || n.ticker.toLowerCase().indexOf(lq) >= 0 || n.summary.toLowerCase().indexOf(lq) >= 0;
      }));
    }
    var key = q || 'market';
    var tickerLike = /^[A-Za-z0-9&_.\-]{1,20}$/.test(key);
    var tag = function (prov) { return function (list) { (Array.isArray(list) ? list : []).forEach(function (a) { if (a && typeof a === 'object') a._provider = prov; }); return list; }; };
    var scanx = function () { return API.get('/api/news/search/' + encodeURIComponent(key), null, { timeout: 25000 }).then(tag('scanx')); };
    return D.swr('news:' + key.toLowerCase(), 120000, function () {
      if (!tickerLike) return scanx();
      var path = '/api/scanx/news/fast/' + encodeURIComponent(key.toLowerCase() === 'market' ? 'market' : key.toUpperCase());
      return API.get(path, null, { timeout: 15000, retries: 0 }).then(function (list) {
        return Array.isArray(list) && list.length ? tag('news-sentiment')(list) : scanx();   // service down / empty -> ScanX search
      }, scanx);
    }).then(function (list) {
      var fb = /^[A-Za-z0-9&_.\-]{1,20}$/.test(key) && key.toLowerCase() !== 'market' ? key : 'MARKET';
      return (Array.isArray(list) ? list : []).map(function (a) { return mapNews(a, fb); })
        .sort(function (a, b) { return b.ts - a.ts; });
    });
  };
  D.loadMarketNews = function () {
    if (D.mode !== 'live') return Promise.resolve(D.NEWS_ITEMS);
    return D.searchNews('market').then(function (list) {
      if (list.length) { D.NEWS_ITEMS.length = 0; list.forEach(function (n) { D.NEWS_ITEMS.push(n); }); }
      try { global.dispatchEvent(new CustomEvent('leverage:news')); } catch (e) {}
      return D.NEWS_ITEMS;
    });
  };
  D.marketMood = function () {
    if (D.mode !== 'live') return Promise.resolve(null);
    return D.swr('mood', 120000, function () { return API.get('/api/scanx/news/market-sentiment', null, { timeout: 15000 }); }).catch(function () { return null; });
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
      D.tapeStocks().forEach(function (x) { if (x && x.price > 0) items.push({ symbol: x.symbol, price: x.price, pct: D.pctChange(x) }); });
      return items;
    };
  }

  /* ---------- boot gate (live mode): hold page DOMContentLoaded code until data is ready ---------- */
  var gated = [], gateOpen = false;
  D.loaderHtml = function (msg, compact) {
    return '<div class="lv-loader' + (compact ? ' lv-loader--chart' : '') + '">' +
      '<div class="lv-loader-logo-wrap">' +
        '<div class="lv-loader-glow"></div>' +
        '<svg class="lv-loader-logo" viewBox="0 0 512 512" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">' +
          '<path d="M423.777 291.234L227.137 465.5L31 259.756L95.4029 282.11L227.137 373.467L321.564 263.685L423.777 291.234Z" fill="white"/>' +
          '<path d="M88.6611 216.851L288.37 47L481 260.111L416.626 234.977L288.37 140.206L190.692 246.927L88.6611 216.851Z" fill="white"/>' +
        '</svg>' +
      '</div>' +
      '<div class="lv-loader-text">' +
        '<span class="lv-loader-dot"></span>' +
        '<span>' + (msg || 'Loading market data\u2026') + '</span>' +
      '</div>' +
    '</div>';
  };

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
    var here = (global.location.pathname.split('/').pop() || '').toLowerCase();
    var msg = here === 'chart.html' ? 'Loading chart data\u2026' : 'Loading market data\u2026';
    var veil = document.createElement('div');
    veil.id = 'lvLoading';
    veil.className = 'lv-loader-overlay';
    veil.setAttribute('role', 'status');
    veil.setAttribute('aria-live', 'polite');
    veil.innerHTML = D.loaderHtml(msg, false);
    D._veil = veil;
    function addVeil() { if (document.body) document.body.appendChild(veil); }
    if (document.body) addVeil(); else orig('DOMContentLoaded', addVeil);
  }
  function dropVeil() {
    var el = D._veil;
    if (!el || !el.parentNode) return;
    D._veil = null;
    el.classList.add('is-fading');
    if (global.LEVERAGE_UI && global.LEVERAGE_UI.enterPage) global.LEVERAGE_UI.enterPage();
    setTimeout(function () { if (el.parentNode) el.remove(); }, 260);
  }

  /* The demo seed list (about 30 large caps) carries invented fundamentals: P/E, ROE, market cap, AI score, rating, target, stop loss.
     In live mode they would look real next to real prices (HDFCBANK "target 1,940" at 854), so they are blanked here and only
     show real values once a backend source exists (the pages already render null as a dash / "not available"). */
  function scrubDemoData() {
    var blank = { pe: null, pb: null, roe: null, mcapCr: null, divYield: null, w52H: null, w52L: null,
                  aiScore: null, rating: '', target: null, sl: null, avgVol: 0, surge: 0, volumeDisplay: '' };
    D.STOCKS.concat(D.INDICES).forEach(function (x) {
      Object.keys(blank).forEach(function (k) { if (k in x) x[k] = blank[k]; });
    });
  }

  if (D.mode === 'live') {
    scrubDemoData();
    installBootGate();
    liveOverrides();
    D.ready = (function () {
      var here = (global.location.pathname.split('/').pop() || '').toLowerCase();
      var pProbe = probe();                                             // runs alongside everything below (no longer a gate in front of it)
      if (['login.html', 'register.html', 'verify-email.html', 'reset-password.html'].indexOf(here) >= 0) return pProbe.then(function () { return D; });   // auth pages need no market data
      var needs = pageNeeds();
      var quiet = function (name) { return function (e) { log(name + ' failed', e); }; };
      prefetchCharts(here);                                             // the page's own chart/candle request starts now, not after "ready"
      var authP = D.auth.refresh().catch(quiet('auth'));
      var jobs = [
        hydrateInstruments().catch(quiet('instruments')),
        hydrateIndices().catch(quiet('indices'))                        // ONE live-prices call: indices + tape + sectors + viewed symbol (+ watchlist / positions join it)
      ];
      if (needs.indexOf('stocks') >= 0) jobs.push(hydrateStocks().catch(quiet('stocks')));
      jobs.push(authP.then(function () {                                // account + page extras (movers, sectors, news, watchlist, positions) once we know who is signed in
        return Promise.all(hydrators.map(function (h) { return Promise.resolve().then(h).catch(quiet('hydrator')); }));
      }));
      return Promise.all(jobs.concat([pProbe])).then(function () {
        return D;                                                       // offline: every call failed quietly, mock data stays
      });
    })().catch(function (e) {
      D.backend.error = (e && (e.detail || e.message)) || 'hydrate failed';
      log('hydration failed — falling back to mock data', e);
      return D;
    }).then(function (d) { D.timing = { readyAt: Math.round(performance.now()) }; return d; });   // ms since navigation start: when the page could first render
    // release the gate once BOTH the DOM is parsed and the data is ready
    var domReady = new Promise(function (res) {
      if (document.readyState !== 'loading') res();
      else EventTarget.prototype.addEventListener.call(document, 'DOMContentLoaded', function () { res(); });
    });
    Promise.all([D.ready, domReady]).then(function () { dropVeil(); D._openGate(); });
  } else {
    D.ready = Promise.resolve(D);
  }

  /* ---- watchlist folders: user-made lists ("Banking", "Long term" ...) on top of the flat watchlist ----
     Signed in: /api/watchlist/folders (kept in the database). Guests and demo mode: kept in this browser.
     A stock can sit in several folders; putting it in a folder stars it; un-starring it takes it out of every folder.
     Every change fires window 'leverage:watchlist' so the Dashboard panel and the Watchlist page stay in step. */
  (function () {
    var KEY = 'lv_wl_folders', folders = [], MAX_FOLDERS = 20, MAX_TICKERS = 100;
    function remote() { return D.mode === 'live' && D.getUser().loggedIn; }
    function emit() { try { global.dispatchEvent(new CustomEvent('leverage:watchlist')); } catch (e) {} }
    function norm(f) { return { id: f.id, name: f.name, tickers: (f.tickers || []).map(function (t) { return String(t).toUpperCase(); }) }; }
    function loadLocal() { try { var v = JSON.parse(global.localStorage.getItem(KEY) || '[]'); return Array.isArray(v) ? v.map(norm) : []; } catch (e) { return []; } }
    function saveLocal() { if (!remote()) { try { global.localStorage.setItem(KEY, JSON.stringify(folders)); } catch (e) {} } }
    function find(id) { return folders.find(function (f) { return String(f.id) === String(id); }); }
    function cleanName(n) { return String(n || '').replace(/\s+/g, ' ').trim(); }
    function bad(msg) { return Promise.resolve({ ok: false, error: msg }); }
    function fail(e) { return { ok: false, error: D.auth && D.auth.errorText ? D.auth.errorText(e) : (e && e.message) || 'Something went wrong' }; }
    function nameError(name, exceptId) {
      if (!name) return 'Give the folder a name.';
      if (name.length > 30) return 'A folder name is at most 30 characters.';
      if (folders.some(function (f) { return String(f.id) !== String(exceptId) && f.name.toLowerCase() === name.toLowerCase(); })) return 'You already have a folder called "' + name + '".';
      return '';
    }
    function star(sym) {                                              // a ticker put in a folder is starred too
      var list = D.getWatchlist();
      if (list.indexOf(sym) < 0) { if (remote()) list.unshift(sym); else D.toggleWatchlist(sym); }
    }
    function upsert(f) {
      var n = norm(f), cur = find(n.id);
      if (cur) { cur.name = n.name; cur.tickers = n.tickers; } else folders.push(n);
    }
    D.wantsFolders = function () {
      var page = (global.location.pathname.split('/').pop() || '').toLowerCase();
      return page === '' || page === 'index.html' || page === 'watchlist.html' || !!(global.document.body && global.document.body.hasAttribute('data-rail-watchlist'));
    };
    D.getFolders = function () { return folders; };
    D.folderLimits = { folders: MAX_FOLDERS, tickers: MAX_TICKERS };
    D.hydrateFolders = function () {
      if (!remote()) { folders = loadLocal(); emit(); return Promise.resolve(); }
      return API.get('/api/watchlist/folders', null, { retries: 1 }).then(function (r) {
        folders = ((r && r.folders) || []).map(norm); emit();
      }).catch(function (e) { log('folders failed', e); });
    };
    D.createFolder = function (name) {
      name = cleanName(name);
      var err = nameError(name); if (err) return bad(err);
      if (folders.length >= MAX_FOLDERS) return bad('You can have at most ' + MAX_FOLDERS + ' folders.');
      if (!remote()) {
        var f = { id: 'l' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5), name: name, tickers: [] };
        folders.push(f); saveLocal(); emit(); return Promise.resolve({ ok: true, folder: f });
      }
      return API.post('/api/watchlist/folders', { name: name }, { retries: 0 }).then(function (r) { upsert(r); emit(); return { ok: true, folder: find(r.id) }; }, fail);
    };
    D.renameFolder = function (id, name) {
      var f = find(id); if (!f) return bad('Folder not found.');
      name = cleanName(name);
      var err = nameError(name, id); if (err) return bad(err);
      if (!remote()) { f.name = name; saveLocal(); emit(); return Promise.resolve({ ok: true }); }
      return API.patch('/api/watchlist/folders/' + encodeURIComponent(id), { name: name }, { retries: 0 }).then(function (r) { upsert(r); emit(); return { ok: true }; }, fail);
    };
    D.deleteFolder = function (id) {
      var f = find(id); if (!f) return bad('Folder not found.');
      var done = function () { folders.splice(folders.indexOf(f), 1); saveLocal(); emit(); return { ok: true }; };
      if (!remote()) return Promise.resolve(done());
      return API.del('/api/watchlist/folders/' + encodeURIComponent(id), null, { retries: 0 }).then(done, fail);
    };
    D.addToFolder = function (id, symbol) {
      var f = find(id); if (!f) return bad('Folder not found.');
      var s = String(symbol || '').toUpperCase();
      if (f.tickers.indexOf(s) >= 0) return Promise.resolve({ ok: true });
      if (f.tickers.length >= MAX_TICKERS) return bad('A folder holds at most ' + MAX_TICKERS + ' stocks.');
      if (!remote()) { f.tickers.push(s); star(s); saveLocal(); emit(); return Promise.resolve({ ok: true }); }
      return API.post('/api/watchlist/folders/' + encodeURIComponent(id) + '/add?ticker=' + encodeURIComponent(s), null, { retries: 0 }).then(function (r) { upsert(r); star(s); emit(); return { ok: true }; }, fail);
    };
    D.removeFromFolder = function (id, symbol) {
      var f = find(id); if (!f) return bad('Folder not found.');
      var s = String(symbol || '').toUpperCase(), i = f.tickers.indexOf(s);
      if (i < 0) return Promise.resolve({ ok: true });
      if (!remote()) { f.tickers.splice(i, 1); saveLocal(); emit(); return Promise.resolve({ ok: true }); }
      return API.del('/api/watchlist/folders/' + encodeURIComponent(id) + '/remove?ticker=' + encodeURIComponent(s), null, { retries: 0 }).then(function (r) { upsert(r); emit(); return { ok: true }; }, fail);
    };
    var baseToggle = D.toggleWatchlist;                              // un-starring takes the stock out of every folder (the server does the same)
    D.toggleWatchlist = function (symbol) {
      var added = baseToggle(symbol), s = String(symbol || '').toUpperCase();
      if (!added) { folders.forEach(function (f) { var i = f.tickers.indexOf(s); if (i >= 0) f.tickers.splice(i, 1); }); saveLocal(); }
      emit();
      return added;
    };
    folders = loadLocal();                                           // guests / demo mode have their folders immediately

    /* Coming back to a page that was frozen in the back/forward cache (or left open in another tab) restores the OLD folder
       list without running any boot code, so a folder made on the Watchlist page only showed after F5. Re-read it then. */
    function resync() { if (D.wantsFolders && D.wantsFolders()) D.hydrateFolders(); }
    global.addEventListener('pageshow', function (ev) { if (ev.persisted) resync(); });
    global.document.addEventListener('visibilitychange', function () { if (!global.document.hidden) resync(); });
    global.addEventListener('storage', function (ev) { if (ev.key === KEY && !remote()) { folders = loadLocal(); emit(); } });   // guest: another tab changed the folders
  })();

  /* ---- clock: keep this page's clock equal to the backend's ----
     The header clock ticks every second from D.clock.now() = this device's clock + an offset. The offset is measured against
     GET /api/time (server UTC, round-trip aware) and re-measured: on load, every 5 minutes, when the tab comes back, when the
     network returns and when the live socket (re)connects. While the backend is down the clock never stops - it keeps counting
     from the last offset - and it retries with back-off (2 s .. 30 s), so a backend that is started again later is picked up by
     itself and the time is exact again without a reload. */
  (function () {
    if (D.mode !== 'live' || !D.clock) return;
    var EVERY = 5 * 60 * 1000, MAX_RTT = 1500, MIN_SHIFT = 300, KEY = 'lv_clock_off';
    var timer = null, running = null, fails = 0, lastOk = 0;
    try {                                                              // start from the last known offset so a wrong device clock is not shown for the first moments of each page
      var saved = JSON.parse(global.localStorage.getItem(KEY) || 'null');
      if (saved && isFinite(saved.off) && Math.abs(saved.off) < 864e5) D.clock.set(Number(saved.off), false);
    } catch (e) {}
    function next(ms) { clearTimeout(timer); timer = setTimeout(sync, ms); }
    function sync() {
      if (running) return running;
      var ctl = new AbortController(), kill = setTimeout(function () { ctl.abort(); }, 5000), t0 = Date.now();
      running = fetch((CFG.apiBase || '') + '/api/time?_=' + t0, { cache: 'no-store', credentials: 'same-origin', signal: ctl.signal })
        .then(function (r) {
          if (!r.ok) throw new Error('HTTP ' + r.status);
          return r.json();
        })
        .then(function (j) {
          var t1 = Date.now(), rtt = t1 - t0;
          var ms = j && j.server_time_ms != null ? Number(j.server_time_ms) : (j && j.server_time != null ? Number(j.server_time) * 1000 + 500 : NaN);   // old servers only send whole seconds
          if (!isFinite(ms) || ms <= 0 || rtt > MAX_RTT) throw new Error('unusable time sample');
          var off = ms - (t0 + rtt / 2);                               // the server stamped its time about half-way through the round trip
          var cur = D.clock.offset();
          if (D.clock.synced() && Math.abs(off - cur) < MIN_SHIFT) off = cur;   // ignore jitter: the digits must never stutter
          D.clock.set(off, true);
          try { global.localStorage.setItem(KEY, JSON.stringify({ off: off })); } catch (e) {}
          fails = 0; lastOk = Date.now(); next(EVERY);
        })
        .catch(function () {                                           // backend down / slow: keep counting, try again soon
          fails++; D.clock.set(D.clock.offset(), false); next(Math.min(30000, 2000 * Math.pow(2, fails - 1)));
        })
        .then(function () { clearTimeout(kill); running = null; });
      return running;
    }
    D.clock.sync = sync;
    D.clock.poke = function () { if (fails > 0 || Date.now() - lastOk > 15000) sync(); };   // the live socket just (re)connected
    document.addEventListener('visibilitychange', function () { if (!document.hidden && Date.now() - lastOk > 60000) sync(); });
    global.addEventListener('online', function () { sync(); });
    global.addEventListener('pageshow', function (ev) { if (ev.persisted) sync(); });
    sync();
  })();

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
      'font:600 10px/16px var(--font-body,"Inter",sans-serif);letter-spacing:.04em;pointer-events:none;opacity:.85;' +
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
