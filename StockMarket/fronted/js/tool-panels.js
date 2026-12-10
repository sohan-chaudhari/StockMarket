/* ==========================================================
   LEVERAGE — SHARED TOOL PANELS (Calendar, Alerts)
   Rendered into the right slide-over sheet by every page that has the
   right tool strip, so the panels look and behave identically everywhere.
   Usage:  if (LEVERAGE_TOOLS.render(panel, { titleEl, descEl, bodyEl, footEl })) return;
   ========================================================== */
(function (global) {
  var D = function () { return global.LEVERAGE_DATA; };
  var UI = function () { return global.LEVERAGE_UI; };
  var IC = function (n, s) { return global.LEVERAGE_ICONS.svg(n, s); };

  var WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  var MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  var TYPE_LABEL = { expiry: 'Expiry', earnings: 'Earnings', dividend: 'Dividend', ipo: 'IPO', holiday: 'Holiday' };
  var TYPE_TONE = { expiry: 'watch', earnings: 'neutral', dividend: 'up', ipo: 'neutral', holiday: 'down' };

  var calFilter = 'all';
  var alertDraft = { symbol: null, op: 'above', price: '' };
  var active = null;   // { panel, ctx } currently rendered

  function esc(s) {
    return String(s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; });
  }
  function money(n) { return '₹' + UI().fmtNum(n); }

  /* ---------- Calendar ---------- */
  function dayLabel(ev, todayMs) {
    var d = new Date(ev.dayMs);
    var base = WEEKDAYS[d.getUTCDay()] + ', ' + d.getUTCDate() + ' ' + MONTHS[d.getUTCMonth()];
    var diff = Math.round((ev.dayMs - todayMs) / 86400000);
    return { text: base, rel: diff === 0 ? 'Today' : diff === 1 ? 'Tomorrow' : '' };
  }

  function renderCalendar(ctx) {
    ctx.titleEl.textContent = 'Calendar';
    ctx.descEl.textContent = 'Expiries, results, dividends & IPOs · next 3 weeks';
    ctx.footEl.innerHTML = '';
    var all = D().getCalendarEvents(21);
    var shown = all.filter(function (e) { return calFilter === 'all' || e.type === calFilter; });
    var now = new Date(Date.now() + 330 * 60000);
    var todayMs = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());

    var chips = [['all', 'All'], ['expiry', 'Expiry'], ['earnings', 'Earnings'], ['dividend', 'Dividends'], ['ipo', 'IPO']]
      .map(function (c) {
        return '<button type="button" class="movers-pill' + (calFilter === c[0] ? ' is-active' : '') + '" data-cal-filter="' + c[0] + '">' + c[1] + '</button>';
      }).join('');

    var html = '<div class="tool-chips" role="group" aria-label="Filter events">' + chips + '</div>';
    if (!shown.length) {
      html += '<div class="ui-empty tool-empty"><p>No ' + (TYPE_LABEL[calFilter] || '').toLowerCase() + ' events in the next 3 weeks.</p></div>';
    } else {
      var lastKey = null;
      shown.forEach(function (ev) {
        if (ev.key !== lastKey) {
          var dl = dayLabel(ev, todayMs);
          html += '<div class="cal-day' + (dl.rel === 'Today' ? ' is-today' : '') + '"><span>' + dl.text + '</span>' + (dl.rel ? '<span class="cal-rel">' + dl.rel + '</span>' : '') + '</div>';
          lastKey = ev.key;
        }
        var link = ev.symbol && ev.symbol !== 'NIFTY' ? ' href="overview.html?ticker=' + encodeURIComponent(ev.symbol) + '"' : '';
        html += '<' + (link ? 'a' : 'div') + ' class="cal-row"' + link + '>' +
          '<div class="cal-main"><div class="cal-title">' + esc(ev.title) + '</div>' +
          (ev.detail ? '<div class="cal-detail">' + esc(ev.detail) + '</div>' : '') + '</div>' +
          '<span class="ui-signal" data-tone="' + TYPE_TONE[ev.type] + '">' + TYPE_LABEL[ev.type] + '</span>' +
          '</' + (link ? 'a' : 'div') + '>';
      });
    }
    ctx.bodyEl.innerHTML = html;
    ctx.bodyEl.querySelectorAll('[data-cal-filter]').forEach(function (b) {
      b.addEventListener('click', function () { calFilter = b.getAttribute('data-cal-filter'); renderCalendar(ctx); });
    });
  }

  /* ---------- Alerts ---------- */
  function opText(a) { return (a.op === 'above' ? 'Above ' : 'Below ') + money(a.price); }

  function renderAlerts(ctx) {
    var data = D();
    ctx.titleEl.textContent = 'Price alerts';
    ctx.descEl.textContent = 'Get notified when a price crosses your level';
    ctx.footEl.innerHTML = '';

    var stocks = (data.STOCKS.length ? data.STOCKS.slice() : data.orderSymbols()).sort(function (a, b) { return a.symbol < b.symbol ? -1 : 1; });
    if (!alertDraft.symbol || !stocks.some(function (s) { return s.symbol === alertDraft.symbol; })) alertDraft.symbol = data.getWatchlist()[0] || stocks[0].symbol;
    var inst = data.findInstrument(alertDraft.symbol);
    if (alertDraft.price === '') alertDraft.price = (inst.price * (alertDraft.op === 'above' ? 1.01 : 0.99)).toFixed(2);

    var active = data.getAlerts();
    var hist = data.getAlertHistory();

    var html =
      '<form class="alert-form" id="alertForm" novalidate>' +
        '<div class="tool-section-title">New alert</div>' +
        '<div class="ui-field"><label class="ui-label" for="alertSymbol">Symbol</label>' +
          '<select class="ui-select" id="alertSymbol">' + stocks.map(function (s) {
            return '<option value="' + esc(s.symbol) + '"' + (s.symbol === alertDraft.symbol ? ' selected' : '') + '>' + esc(s.symbol) + ' · ' + esc(s.name) + '</option>';
          }).join('') + '</select>' +
          '<span class="alert-now">Now <span class="num">' + money(inst.price) + '</span></span></div>' +
        '<div class="ui-field"><span class="ui-label">Condition</span>' +
          '<div class="ui-toggle-group alert-op" role="group" aria-label="Condition">' +
            '<button type="button" class="ui-toggle-btn' + (alertDraft.op === 'above' ? ' is-active' : '') + '" data-alert-op="above">Price above</button>' +
            '<button type="button" class="ui-toggle-btn' + (alertDraft.op === 'below' ? ' is-active' : '') + '" data-alert-op="below">Price below</button>' +
          '</div></div>' +
        '<div class="ui-field"><label class="ui-label" for="alertPrice">Price (₹)</label>' +
          '<input class="ui-input ui-mono" type="number" step="0.05" min="0" id="alertPrice" inputmode="decimal" value="' + esc(alertDraft.price) + '" /></div>' +
        '<p class="pnl-edit-error" id="alertError" role="alert" hidden></p>' +
        '<button type="submit" class="ui-btn ui-btn--primary alert-submit">' + IC('plus', 14) + '<span>Create alert</span></button>' +
      '</form>';

    html += '<div class="tool-section-title">Active <span class="panel-count">' + active.length + '</span></div>';
    if (!active.length) {
      html += '<div class="ui-empty tool-empty"><p>No active alerts. Create one above.</p></div>';
    } else {
      html += '<div class="alert-list">' + active.map(function (a) {
        var cur = data.findInstrument(a.symbol).price;
        var dist = (a.price - cur) / cur * 100;
        return '<div class="alert-row"><div class="cal-main">' +
          '<div class="cal-title"><a href="overview.html?ticker=' + encodeURIComponent(a.symbol) + '">' + esc(a.symbol) + '</a> · ' + opText(a) + '</div>' +
          '<div class="cal-detail">Now <span class="num">' + money(cur) + '</span> · <span class="num">' + (dist >= 0 ? '+' : '') + dist.toFixed(2) + '%</span> away · ' + esc(a.createdAt) + '</div></div>' +
          '<button type="button" class="ui-btn ui-btn--ghost ui-btn--icon-sm" data-alert-del="' + esc(a.id) + '" aria-label="Delete alert for ' + esc(a.symbol) + '">' + IC('trash-2', 14) + '</button></div>';
      }).join('') + '</div>';
    }

    if (hist.length) {
      html += '<div class="tool-section-title">Triggered</div><div class="alert-list">' + hist.slice(0, 5).map(function (h) {
        return '<div class="alert-row is-done"><div class="cal-main">' +
          '<div class="cal-title">' + esc(h.symbol) + ' crossed ' + (h.op === 'above' ? 'above ' : 'below ') + money(h.price) + '</div>' +
          '<div class="cal-detail">Hit <span class="num">' + money(h.hit) + '</span> · ' + esc(h.triggeredAt) + '</div></div></div>';
      }).join('') + '</div>';
    }
    ctx.bodyEl.innerHTML = html;

    var form = ctx.bodyEl.querySelector('#alertForm');
    var err = ctx.bodyEl.querySelector('#alertError');
    ctx.bodyEl.querySelector('#alertSymbol').addEventListener('change', function (e) {
      alertDraft.symbol = e.target.value; alertDraft.price = ''; renderAlerts(ctx);
    });
    ctx.bodyEl.querySelectorAll('[data-alert-op]').forEach(function (b) {
      b.addEventListener('click', function () { alertDraft.op = b.getAttribute('data-alert-op'); alertDraft.price = ''; renderAlerts(ctx); });
    });
    ctx.bodyEl.querySelector('#alertPrice').addEventListener('input', function (e) { alertDraft.price = e.target.value; });
    form.addEventListener('submit', function (e) {
      e.preventDefault();
      var res = data.addAlert(alertDraft.symbol, alertDraft.op, ctx.bodyEl.querySelector('#alertPrice').value);
      if (!res.ok) { err.textContent = res.error; err.hidden = false; return; }
      alertDraft.price = '';
      UI().toast('Alert created', res.alert.symbol + ' ' + (res.alert.op === 'above' ? 'above ' : 'below ') + money(res.alert.price), 'success');
      renderAlerts(ctx);
    });
    ctx.bodyEl.querySelectorAll('[data-alert-del]').forEach(function (b) {
      b.addEventListener('click', function () { data.removeAlert(b.getAttribute('data-alert-del')); renderAlerts(ctx); });
    });
  }


  /* ---------- Paper Trade (shared by Dashboard, Overview, Chart) ----------
     ctx.trade = { symbol, searchable }  searchable = true only where no stock is in context
     (Dashboard). On a stock's Overview / Chart page the symbol is fixed. */
  var T = { side: 'BUY', type: 'MARKET', qty: 10, limit: '', sl: '', tp: '', lastKey: '' };

  function renderTrade(ctx) {
    var d = D(), ui = UI(), cfg = ctx.trade || {};
    var inst = d.findInstrument(cfg.symbol || 'RELIANCE');
    var buy = T.side === 'BUY';
    var key = inst.symbol + '|' + T.side;
    if (T.lastKey !== key) {            // new stock or side: restart SL / target from sensible defaults
      T.sl = (inst.price * (buy ? 0.97 : 1.03)).toFixed(2);
      T.tp = (inst.price * (buy ? 1.05 : 0.95)).toFixed(2);
      T.lastKey = key;
    }
    var pct = d.pctChange(inst), up = pct >= 0;

    ctx.titleEl.textContent = 'Paper Trade';
    ctx.descEl.textContent = 'Practice with virtual money';

    ctx.bodyEl.innerHTML =
      (cfg.searchable
        ? '<div class="ui-field"><label class="ui-label" for="ptSearch">Stock</label>' +
            '<div class="ui-command-input-wrap">' + IC('search', 14) +
            '<input type="text" class="ui-command-input" id="ptSearch" placeholder="Search RELIANCE, TCS, INFY..." value="' + esc(inst.symbol) + '" autocomplete="off" /></div>' +
            '<div class="pt-picks" id="ptPicks"></div></div>'
        : '') +
      '<div class="pt-instrument">' +
        '<div><strong>' + esc(inst.symbol) + '</strong><span>' + esc(inst.name) + '</span></div>' +
        '<div class="pt-quote"><b class="ui-mono">' + money(inst.price) + '</b><span class="ui-mono ' + (up ? 'ui-text-green' : 'ui-text-red') + '">' + (up ? '+' : '') + pct.toFixed(2) + '%</span></div>' +
      '</div>' +
      '<div class="ui-segment ui-segment--side" role="group" aria-label="Side">' +
        '<button type="button" class="ui-segment-btn' + (buy ? ' is-buy' : '') + '" data-pt-side="BUY" aria-pressed="' + buy + '">Buy</button>' +
        '<button type="button" class="ui-segment-btn' + (!buy ? ' is-sell' : '') + '" data-pt-side="SELL" aria-pressed="' + (!buy) + '">Sell</button>' +
      '</div>' +
      '<div class="ui-segment" role="group" aria-label="Order type">' +
        '<button type="button" class="ui-segment-btn' + (T.type === 'MARKET' ? ' is-on' : '') + '" data-pt-type="MARKET">Market</button>' +
        (d.mode === 'live' ? '' : '<button type="button" class="ui-segment-btn' + (T.type === 'LIMIT' ? ' is-on' : '') + '" data-pt-type="LIMIT">Limit</button>') +
      '</div>' +
      '<div class="pt-grid">' +
        '<div class="ui-field"><label class="ui-label" for="ptQty">Quantity</label><input class="ui-input ui-mono" type="number" id="ptQty" min="1" step="1" value="' + esc(T.qty) + '" /></div>' +
        (T.type === 'LIMIT'
          ? '<div class="ui-field"><label class="ui-label" for="ptLimit">Limit price</label><input class="ui-input ui-mono" type="number" id="ptLimit" step="0.05" value="' + esc(T.limit || inst.price.toFixed(2)) + '" /></div>'
          : '<div class="ui-field"><label class="ui-label">Price</label><input class="ui-input ui-mono" value="Market" disabled /></div>') +
      '</div>' +
      '<div class="pt-grid">' +
        '<div class="ui-field"><label class="ui-label" for="ptSl">Stop loss</label><input class="ui-input ui-mono" type="number" id="ptSl" step="0.05" value="' + esc(T.sl) + '" /><span class="pt-hint" id="ptSlHint"></span></div>' +
        '<div class="ui-field"><label class="ui-label" for="ptTp">Target (TP)</label><input class="ui-input ui-mono" type="number" id="ptTp" step="0.05" value="' + esc(T.tp) + '" /><span class="pt-hint" id="ptTpHint"></span></div>' +
      '</div>' +
      '<dl class="pt-summary" id="ptSummary"></dl>' +
      '<p class="pt-error" id="ptError" role="alert" hidden></p>';

    ctx.footEl.innerHTML =
      '<button type="button" class="ui-btn ' + (buy ? 'ui-btn--buy' : 'ui-btn--sell') + '" id="ptSubmit" style="width:100%;">' + (buy ? 'Buy ' : 'Sell ') + esc(inst.symbol) + '</button>' +
      '<p class="pt-note">Paper trading uses virtual money. No real orders are placed.</p>';

    function num(id) { var e = document.getElementById(id); return e ? parseFloat(e.value) : NaN; }
    function entryPrice() { return T.type === 'LIMIT' && num('ptLimit') > 0 ? num('ptLimit') : inst.price; }

    function summary() {
      var qty = Math.max(0, Math.floor(num('ptQty')) || 0), px = entryPrice();
      var sl = num('ptSl'), tp = num('ptTp');
      var value = qty * px, margin = d.mode === 'live' ? value : value * 0.2;
      var risk = isFinite(sl) ? Math.abs(px - sl) * qty : NaN;
      var reward = isFinite(tp) ? Math.abs(tp - px) * qty : NaN;
      var rr = risk > 0 && reward >= 0 ? (reward / risk).toFixed(2) : '--';
      function hint(id, lvl) { var e = document.getElementById(id); if (e) e.textContent = isFinite(lvl) && px ? ((lvl - px) / px * 100 >= 0 ? '+' : '') + ((lvl - px) / px * 100).toFixed(2) + '% from entry' : ''; }
      hint('ptSlHint', sl); hint('ptTpHint', tp);
      function row(k, v, cls) { return '<div><dt>' + k + '</dt><dd class="ui-mono ' + (cls || '') + '">' + v + '</dd></div>'; }
      document.getElementById('ptSummary').innerHTML =
        row('Order value', money(value)) +
        row(d.mode === 'live' ? 'Cost (full order value)' : 'Margin required (5x)', money(margin)) +
        row('Available balance', money(d.getBalance())) +
        row('Max risk', isFinite(risk) ? money(risk) : '--', 'ui-text-red') +
        row('Max reward', isFinite(reward) ? money(reward) : '--', 'ui-text-green') +
        row('Risk : Reward', rr === '--' ? '--' : '1 : ' + rr);
    }
    summary();

    function keep() { T.qty = document.getElementById('ptQty').value; var l = document.getElementById('ptLimit'); if (l) T.limit = l.value; T.sl = document.getElementById('ptSl').value; T.tp = document.getElementById('ptTp').value; }
    ['ptQty', 'ptLimit', 'ptSl', 'ptTp'].forEach(function (id) {
      var e = document.getElementById(id);
      if (e) e.addEventListener('input', function () { keep(); summary(); document.getElementById('ptError').hidden = true; });
    });
    ctx.bodyEl.querySelectorAll('[data-pt-side]').forEach(function (b) { b.addEventListener('click', function () { keep(); T.side = b.getAttribute('data-pt-side'); renderTrade(ctx); }); });
    ctx.bodyEl.querySelectorAll('[data-pt-type]').forEach(function (b) { b.addEventListener('click', function () { keep(); T.type = b.getAttribute('data-pt-type'); renderTrade(ctx); }); });

    if (cfg.searchable) {
      var inp = document.getElementById('ptSearch'), picks = document.getElementById('ptPicks');
      var showPicks = function (q) {
        var pool = d.mode === 'live' && q ? d.searchAll(q).filter(function (r) { return r.kind === 'Stock'; }).map(function (r) { return d.findInstrument(r.symbol); })
                 : (d.STOCKS.length ? d.STOCKS : d.orderSymbols());
        picks.innerHTML = pool.filter(function (x) { return !q || x.symbol.toLowerCase().indexOf(q.toLowerCase()) >= 0 || x.name.toLowerCase().indexOf(q.toLowerCase()) >= 0; }).slice(0, 5)
          .map(function (x) { return '<button type="button" class="ui-signal pt-pick" data-tone="watch" data-pt-pick="' + x.symbol + '">' + x.symbol + '</button>'; }).join('');
        picks.querySelectorAll('[data-pt-pick]').forEach(function (b) {
          b.addEventListener('click', function () { keep(); cfg.symbol = b.getAttribute('data-pt-pick'); if (cfg.onSymbol) cfg.onSymbol(cfg.symbol); renderTrade(ctx); });
        });
      };
      showPicks('');
      inp.addEventListener('input', function () { showPicks(inp.value); });
    }

    document.getElementById('ptSubmit').addEventListener('click', function () {
      keep();
      var err = document.getElementById('ptError');
      var qty = Math.floor(parseFloat(T.qty)), px = entryPrice(), sl = parseFloat(T.sl), tp = parseFloat(T.tp), msg = '';
      if (!(qty >= 1)) msg = 'Enter a quantity of at least 1.';
      else if (T.type === 'LIMIT' && !(parseFloat(T.limit) > 0)) msg = 'Enter a limit price.';
      else if (isFinite(sl) && (buy ? sl >= px : sl <= px)) msg = buy ? 'Stop loss must be below the entry price for a buy.' : 'Stop loss must be above the entry price for a sell.';
      else if (isFinite(tp) && (buy ? tp <= px : tp >= px)) msg = buy ? 'Target must be above the entry price for a buy.' : 'Target must be below the entry price for a sell.';
      if (msg) { err.textContent = msg; err.hidden = false; return; }
      var submit = document.getElementById('ptSubmit');
      if (submit.disabled) return;                                       // one click = one order
      if (d.mode === 'live' && !d.getUser().loggedIn) { ui.openDialog('authDialogBackdrop'); return; }
      if (d.mode === 'live' && !d.getMarketStatus().open) { err.textContent = 'The market is closed. Paper trades can be placed between 09:15 and 15:30 IST on trading days.'; err.hidden = false; return; }
      submit.disabled = true;
      d.orders.place({ symbol: inst.symbol, side: T.side, qty: qty, sl: isFinite(sl) ? sl : '', tp: isFinite(tp) ? tp : '', limit: T.type === 'LIMIT' ? T.limit : '' }).then(function (res) {
        submit.disabled = false;
        if (!res.ok) {
          if (res.needsLogin) { ui.openDialog('authDialogBackdrop'); return; }
          err.textContent = res.error; err.hidden = false; return;
        }
        ui.updateAuthHeaderUI();
        ui.toast(res.duplicate ? 'Order already processed' : 'Order placed', (buy ? 'Bought ' : 'Sold ') + res.qty + ' ' + res.symbol + ' @ ' + money(res.price) + ' (paper)', 'success');
        renderTrade(ctx);
      });
    });
  }

  function render(panel, ctx) {
    if (panel === 'calendar') { active = { panel: panel, ctx: ctx }; renderCalendar(ctx); return true; }
    if (panel === 'trade' && ctx.trade) { active = { panel: panel, ctx: ctx }; renderTrade(ctx); return true; }
    if (panel === 'alerts') { active = { panel: panel, ctx: ctx }; renderAlerts(ctx); return true; }
    return false;
  }

  // An alert fired while the alerts panel is open: refresh it so the lists stay true.
  document.addEventListener('leverage:alert-fired', function () {
    if (active && active.panel === 'alerts' && active.ctx.bodyEl.isConnected && active.ctx.bodyEl.closest('.ui-sheet[data-open="true"]')) renderAlerts(active.ctx);
  });

  global.LEVERAGE_TOOLS = { render: render };
})(window);
