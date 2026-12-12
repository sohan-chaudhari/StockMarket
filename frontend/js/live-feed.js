/* ==========================================================
   LEVERAGE — live price feed (Phase 4)
   WebSocket /ws/dashboard -> LEVERAGE_DATA instruments (INDICES / STOCKS / extras).
   Pages re-render through D.onTick (mock-data.js fires listeners every ~2.8 s).
   - subscribes: the 5 indices, the viewed symbol, the busiest working-set stocks,
     plus anything pages add with D.watch(['SBIN', ...])
   - reconnects with back-off, pings, closes on pagehide (bfcache) and reopens on pageshow
   - REST fallback: POST /api/live-prices every 10 s while the socket is down
   - D.getMarketStatus() follows the backend 'market_status' message (holidays included)
   Live mode only; in mock mode this file does nothing.
   ========================================================== */
(function (global) {
  var D = global.LEVERAGE_DATA, CFG = global.LEVERAGE_CONFIG || {}, API = global.LEVERAGE_API;
  if (!D || D.mode !== 'live' || !API) return;

  var MAX_TOPICS = 200;
  var ws = null, open = false, closing = false, retry = 0, retryTimer = null, pingTimer = null, pollTimer = null;
  var topics = {};                                  // symbol -> true
  var sent = {};                                    // symbols the server already has
  var marketStatus = null;                          // 'open' | 'closed' | ... from the backend
  var lastTickAt = 0, lastMoversAt = 0, stats = { msgs: 0, bytes: 0, types: {}, since: Date.now() };

  function log() { if (CFG.debug && global.console) console.log.apply(console, ['[LEVERAGE ws]'].concat([].slice.call(arguments))); }

  function viewedSymbol() {
    var m = /[?&](?:ticker|symbol)=([^&]+)/i.exec(global.location.search);
    return m ? decodeURIComponent(m[1]).toUpperCase() : null;
  }

  function send(obj) { try { if (ws && open) ws.send(JSON.stringify(obj)); } catch (e) {} }

  function syncSubscriptions() {
    var want = Object.keys(topics).slice(0, MAX_TOPICS);
    var add = want.filter(function (s) { return !sent[s]; });
    var drop = Object.keys(sent).filter(function (s) { return !topics[s]; });
    if (add.length) { send({ type: 'subscribe', topics: add }); add.forEach(function (s) { sent[s] = true; }); }
    if (drop.length) { send({ type: 'unsubscribe', topics: drop }); drop.forEach(function (s) { delete sent[s]; }); }
  }

  /* Topics are owned by scopes ('indices', 'tape', 'view', 'movers:all', 'watchlist', 'positions', 'sectors', 'stocks' ...).
     The subscription is the union of all scopes, so a widget that goes away (or changes its list) releases its symbols:
     only what is on screen is streamed. */
  var scopes = {};
  function recompute() {
    var t = {};
    Object.keys(scopes).forEach(function (sc) { Object.keys(scopes[sc]).forEach(function (s) { t[s] = true; }); });
    topics = t;
    syncSubscriptions();
  }
  function toSet(syms, into) {
    (syms || []).forEach(function (s) { s = String(s || '').toUpperCase(); if (s) into[s] = true; });
    return into;
  }
  D.setWatch = function (scope, syms) { scopes[scope] = toSet(syms, {}); recompute(); };            // replace this scope's list
  D.watch = function (syms, scope) { scope = scope || 'misc'; scopes[scope] = toSet(syms, scopes[scope] || {}); recompute(); };   // add to a scope
  D.unwatch = function (syms, scope) {
    Object.keys(scopes).forEach(function (sc) {
      if (scope && sc !== scope) return;
      (syms || []).forEach(function (s) { delete scopes[sc][String(s || '').toUpperCase()]; });
    });
    recompute();
  };

  function onPrices(data) {
    var n = 0;
    Object.keys(data || {}).forEach(function (sym) {
      if (sym.charAt(0) === '_') return;
      if (D._applyQuote(sym, data[sym])) n++;
    });
    if (n) { lastTickAt = Date.now(); if (D._priceTick) D._priceTick(); }   // fast in-place updates (throttled in mock-data.js)
  }

  /* ---------- socket ---------- */
  function url() {
    return (global.location.protocol === 'https:' ? 'wss://' : 'ws://') + global.location.host + (CFG.wsPath || '/ws/dashboard');
  }
  function connect() {
    if (ws || closing || document.hidden && retry > 0) return;
    try { ws = new WebSocket(url()); } catch (e) { scheduleRetry(); return; }
    ws.onopen = function () {
      open = true; retry = 0; sent = {};
      log('open');
      if (D.clock && D.clock.poke) D.clock.poke();            // backend (re)started -> re-measure its time right away
      syncSubscriptions();
      clearInterval(pingTimer);
      pingTimer = setInterval(function () { send({ type: 'ping' }); }, 25000);
      stopPoll();
    };
    ws.onmessage = function (e) {
      var m; try { m = JSON.parse(e.data); } catch (x) { return; }
      stats.msgs++; stats.bytes += e.data.length; stats.types[m.type] = (stats.types[m.type] || 0) + 1;
      if (m.type === 'price_update') onPrices(m.data);
      else if (m.type === 'market_movers') { lastMoversAt = Date.now(); D._setMovers('all', m.data); }
      else if (m.type === 'market_status') {
        marketStatus = m.status;
        D.backend.marketOpen = m.status === 'open';
      }
    };
    ws.onclose = function () {
      open = false; ws = null; clearInterval(pingTimer);
      log('closed');
      if (!closing) { startPoll(); scheduleRetry(); }
    };
    ws.onerror = function () { /* onclose follows; stay quiet (bfcache / navigation noise) */ };
  }
  function scheduleRetry() {
    clearTimeout(retryTimer);
    var wait = Math.min(30000, 1000 * Math.pow(2, retry++)) + Math.random() * 500;
    retryTimer = setTimeout(connect, wait);
  }

  /* ---------- REST fallback ---------- */
  function pollOnce() {
    var syms = Object.keys(topics).slice(0, 60);
    if (!syms.length || document.hidden) return;
    API.post('/api/live-prices', { tickers: syms }, { noCsrf: true, retries: 0 }).then(onPrices).catch(function () {});
  }
  function startPoll() { if (!pollTimer) { pollOnce(); pollTimer = setInterval(pollOnce, 10000); } }
  function stopPoll() { clearInterval(pollTimer); pollTimer = null; }

  /* ---------- private socket: order events (TP / SL executed, limit orders filled or expired by the server) ---------- */
  var uws = null, uRetry = 0, uTimer = null, uStopped = false, uRejectedAt = 0;
  function money(n) { return (n >= 0 ? '+\u20b9' : '-\u20b9') + Math.abs(Number(n) || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 }); }
  function inr(n) { return '\u20b9' + (Number(n) || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 }); }
  function userConnect() {
    if (uws || uStopped || !D.getUser || !D.getUser().loggedIn) return;
    var sinceReject = Date.now() - uRejectedAt;
    if (sinceReject < 60000) {                                     // rejected (4001) less than a minute ago: at most one attempt per minute
      clearTimeout(uTimer); uTimer = setTimeout(userConnect, 60000 - sinceReject); return;
    }
    try { uws = new WebSocket((global.location.protocol === 'https:' ? 'wss://' : 'ws://') + global.location.host + (CFG.userWsPath || '/ws/user')); }
    catch (e) { uws = null; return; }
    var sock = uws;
    sock.onopen = function () { try { sock.send(JSON.stringify({ token: '' })); } catch (e) {} };   // the HttpOnly session cookie authenticates the handshake
    sock.onmessage = function (e) {
      var m; try { m = JSON.parse(e.data); } catch (x) { return; }
      if (m.type === 'authenticated') { uRetry = 0; }
      else if (m.type === 'ping') { try { sock.send(JSON.stringify({ type: 'pong' })); } catch (x) {} }
      else if (m.type === 'order_filled' && m.data) {
        var d = m.data, tp = d.order_type === 'TP';
        if (global.LEVERAGE_UI) {
          if (d.order_type === 'LIMIT_ENTRY') {                      // a resting limit order reached its price: the server opened the position
            global.LEVERAGE_UI.toast('Limit order filled', (d.position_type === 'SHORT' ? 'Sold ' : 'Bought ') + d.quantity + ' ' + d.ticker +
              ' @ ' + inr(d.execution_price) + (Number(d.limit_price) > 0 && Number(d.limit_price) !== Number(d.execution_price) ? ' (limit ' + inr(d.limit_price) + ')' : '') + ' \u00b7 paper', 'success');
          } else {
            global.LEVERAGE_UI.toast(tp ? 'Take-profit hit' : 'Stop-loss hit',
              d.ticker + ' closed at \u20b9' + Number(d.execution_price).toFixed(2) + ' \u00b7 P&L ' + money(d.pnl), Number(d.pnl) >= 0 ? 'success' : 'info');
          }
        }
        D.trading.onFill(d).then(function () { if (global.LEVERAGE_UI && global.LEVERAGE_UI.refreshPnlBar) global.LEVERAGE_UI.refreshPnlBar(); });   // positions, pending orders and balance
      }
      else if (m.type === 'order_expired' && m.data) {               // a day order reached 15:30 IST unfilled: the server returned its reserve
        var x = m.data;
        if (global.LEVERAGE_UI) global.LEVERAGE_UI.toast('Limit order expired', (x.position_type === 'SHORT' ? 'Sell ' : 'Buy ') + x.quantity + ' ' + x.ticker +
          ' @ ' + inr(x.limit_price) + ' did not fill today \u00b7 ' + inr(x.refunded) + ' returned to your balance', 'info');
        D.trading.onFill(x).then(function () { if (global.LEVERAGE_UI && global.LEVERAGE_UI.refreshPnlBar) global.LEVERAGE_UI.refreshPnlBar(); });
      }
    };
    sock.onclose = function (ev) {
      if (uws === sock) uws = null;
      clearTimeout(uTimer);
      var code = ev && ev.code;
      if (code === 4001) {                                         // the server rejected the session: re-check it instead of retrying forever
        uRejectedAt = Date.now();
        if (D.auth && D.auth.refresh) D.auth.refresh();              // still valid -> reconnect (after the 1-min cooldown); expired -> guest, no retry
        return;
      }
      var wait = code === 1013 ? 300000                              // too many sessions open: try again in 5 min, not in a tight loop
        : Math.min(30000, 1000 * Math.pow(2, uRetry++)) + Math.random() * 500;
      if (!uStopped && D.getUser().loggedIn) uTimer = setTimeout(userConnect, wait);
    };
    sock.onerror = function () {};
  }
  function userStop() { uStopped = true; clearTimeout(uTimer); try { if (uws) uws.close(1000); } catch (e) {} uws = null; }
  global.addEventListener('leverage:auth', function () {
    if (D.getUser().loggedIn) { uStopped = false; uRetry = 0; userConnect(); } else userStop();
  });

  /* Every symbol with an active price alert stays subscribed (any listed stock, not only the ones on screen), so an alert
     fires from live ticks on whatever page is open. */
  function watchAlerts() { if (D.getAlerts) D.setWatch('alerts', D.getAlerts().map(function (a) { return a.symbol; })); }
  global.addEventListener('leverage:alerts', watchAlerts);

  /* ---------- lifecycle ---------- */
  function start() {
    if (!D.backend.online) return;                 // offline: pages keep what they have
    uStopped = false; userConnect();
    D.setWatch('indices', D.INDICES.map(function (x) { return x.symbol; }));
    D.setWatch('tape', D.tapeStocks().map(function (x) { return x.symbol; }));
    watchAlerts();
    var v = viewedSymbol(); if (v) D.setWatch('view', [v]);
    closing = false;
    connect();
    // if the socket is slow to come up, fall back to polling meanwhile
    setTimeout(function () { if (!open) startPoll(); }, 4000);
  }
  function stop() {
    userStop();
    closing = true;
    clearTimeout(retryTimer); clearInterval(pingTimer); stopPoll();
    try { if (ws) ws.close(1000); } catch (e) {}
    ws = null; open = false;
  }
  global.addEventListener('pagehide', stop);
  global.addEventListener('beforeunload', stop);
  global.addEventListener('pageshow', function (ev) { if (ev.persisted) { start(); } });
  document.addEventListener('visibilitychange', function () {
    if (!document.hidden && !ws && !closing && D.backend.online) { retry = 0; connect(); }
  });

  /* market status follows the backend (knows holidays) */
  var baseStatus = D.getMarketStatus;
  D.getMarketStatus = function () {
    var s = baseStatus();
    if (marketStatus) s.open = marketStatus === 'open';
    else if (D.backend.marketOpen != null) s.open = !!D.backend.marketOpen;
    return s;
  };
  D.feed = { isOpen: function () { return open; }, lastTickAt: function () { return lastTickAt; }, lastMoversAt: function () { return lastMoversAt; }, stats: function () { return stats; }, topics: function () { return Object.keys(topics); } };

  D.ready.then(start);
})(window);
