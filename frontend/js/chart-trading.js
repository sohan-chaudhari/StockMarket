/* ==========================================================
   LEVERAGE — Trade from the chart (same behaviour as TradingView's on-chart trading).

   LEVERAGE_CHART_TRADING.attach({ chart, series, host, symbol: fn -> 'RELIANCE', last: fn -> last price }) -> { destroy() }

   - Right-click the chart (or hover the price axis and press the (+) button, or Alt+Shift+B / Alt+Shift+S): a menu offers the order that makes sense
     for that price - BELOW the last price "Buy limit", ABOVE it "Sell limit" (the server has limit orders only; there is no stop order).
   - A DRAFT order is a dashed line with a "qty | type" tag, its price on the axis, a green TARGET line and an orange STOP line (the profit / loss
     if each is hit is written in its tag), the shaded zones between them and a connector. Drag a tag's grip to move that line; click the quantity
     to edit it; (-) removes the target or the stop. Nothing is sent until the tick; the undo arrow throws the draft away.
   - Your PENDING limit orders and OPEN positions are drawn too (position tag = live profit / loss): x on a pending order cancels it, x on a
     position closes it at the market.
   The server stays the authority: the chart only sends the same calls as the Trade panel (LEVERAGE_DATA.orders.place / cancel / close).
   ========================================================== */
(function (global) {
  var TICK = 0.05;
  function D() { return global.LEVERAGE_DATA; }
  function UI() { return global.LEVERAGE_UI; }
  function esc(s) { return String(s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function fmt(n) { return Number(n).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 }); }
  function snap(p) { return Math.round(p / TICK) * TICK; }
  function money(n) { return (n < 0 ? '-' : '+') + '₹' + fmt(Math.abs(n)); }
  function IC(n, s) { return global.LEVERAGE_ICONS ? global.LEVERAGE_ICONS.svg(n, s) : ''; }

  var styled = false;
  function addStyle() {
    if (styled) return; styled = true;
    var st = document.createElement('style');
    st.textContent =
      '.lt-layer{position:absolute;inset:0;z-index:8;pointer-events:none;overflow:hidden;font-family:var(--font-mono);font-variant-numeric:tabular-nums}' +
      '.lt-layer.lt-passthrough,.lt-layer.lt-passthrough *{pointer-events:none!important}' +
      '.lt-row{position:absolute;left:0;right:0;top:0;height:0;will-change:transform}' +
      '.lt-line{position:absolute;left:0;right:var(--lt-axis,68px);border-top:1px dotted var(--lt-c)}' +
      '.lt-buy .lt-line,.lt-sell .lt-line{border-top-style:dashed}' +
      '.lt-row.is-solid .lt-line{border-top-style:solid}' +
      '.lt-axis{position:absolute;right:0;width:var(--lt-axis,68px);height:18px;margin-top:-9px;line-height:16px;text-align:center;font-size:11px;font-weight:600;color:#fff;background:var(--bg-canvas);border:1px solid var(--lt-c);box-sizing:border-box}' +
      '.lt-row.is-active .lt-axis{background:var(--lt-c);color:#fff}.lt-sl.is-active .lt-axis{color:#131722}' +
      '.lt-grp{position:absolute;right:calc(var(--lt-axis,68px) + 62px);margin-top:-11px;height:22px;display:flex;align-items:center;gap:8px;pointer-events:none}' +
      '.lt-tag{position:relative;height:22px;display:flex;align-items:center;pointer-events:auto;box-sizing:border-box;margin-right:7px;' +
        'background:#10141f;border:1px solid var(--lt-c);border-radius:4px 0 0 4px;color:#fff;font-size:12px;font-weight:600;white-space:nowrap}' +
      '.lt-tag::after{content:"";position:absolute;right:-6px;top:50%;width:14px;height:14px;margin-top:-7px;transform:scaleX(.7) rotate(45deg);background:inherit;border-top:1px solid var(--lt-c);border-right:1px solid var(--lt-c);border-radius:0 3px 0 0;z-index:-1}' +
      '.lt-tag{background:#131722}.lt-row.is-active .lt-tag{box-shadow:0 0 0 1px var(--lt-c)}' +
      '.lt-tag>*{height:20px;display:inline-flex;align-items:center;padding:0 7px}' +
      '.lt-tag>*+*{border-left:1px solid rgba(255,255,255,.18)}' +
      '.lt-grip{cursor:ns-resize;touch-action:none;padding:0 3px!important;margin:-1px 0 -1px -1px;height:22px!important;background:var(--lt-c);color:#fff;border-radius:3px 0 0 3px}' +
      '.lt-sl .lt-grip{color:#131722}.lt-grip:hover{filter:brightness(1.15)}' +
      '.lt-qty{width:34px;box-sizing:border-box;background:transparent;border:0;color:inherit;font:inherit;text-align:center;outline:none;padding:0 2px;-moz-appearance:textfield}' +
      '.lt-qty::-webkit-outer-spin-button,.lt-qty::-webkit-inner-spin-button{-webkit-appearance:none;margin:0}' +
      '.lt-btn{width:22px;height:22px;border-radius:50%;display:inline-grid;place-items:center;pointer-events:auto;cursor:pointer;flex:none;' +
        'border:1.5px solid var(--lt-c);background:var(--bg-canvas);color:var(--lt-c);padding:0;font:inherit}' +
      '.lt-btn:hover{background:var(--lt-c);color:#fff}.lt-btn svg{width:13px;height:13px}' +
      '.lt-ok{width:26px;height:26px;background:var(--tv-buy);border-color:var(--tv-buy);color:#fff;box-shadow:0 0 0 4px rgba(41,98,255,.28)}' +
      '.lt-undo{color:var(--tv-buy);border-color:var(--tv-buy)}.lt-undo:hover,.lt-ok:hover{background:var(--tv-buy);color:#fff}' +
      '.lt-dot{position:absolute;right:calc(var(--lt-axis,68px) + 36px);width:9px;height:9px;margin:-4px -0 0 0;border-radius:50%;border:1.5px solid var(--lt-c);background:var(--bg-canvas);box-sizing:border-box}' +
      '.lt-buy .lt-dot,.lt-sell .lt-dot{background:var(--lt-c)}' +
      '.lt-zone{position:absolute;left:0;right:var(--lt-axis,68px);pointer-events:none}' +
      '.lt-conn{position:absolute;width:0;border-left:1.5px solid var(--tv-buy);right:calc(var(--lt-axis,68px) + 40px);pointer-events:none}' +
      '.lt-plus{position:absolute;right:calc(var(--lt-axis,68px) - 8px);width:20px;height:20px;margin-top:-10px;display:none;place-items:center;pointer-events:auto;cursor:pointer;' +
        'border-radius:50%;border:1px solid var(--text-secondary);background:var(--bg-canvas);color:var(--text-primary);padding:0;font-size:14px;line-height:1}' +
      '.lt-menu{position:absolute;z-index:3;min-width:240px;padding:6px;pointer-events:auto;border-radius:10px;background:var(--glass-pop,#141416);' +
        '-webkit-backdrop-filter:blur(18px);backdrop-filter:blur(18px);border:1px solid var(--glass-line,rgba(255,255,255,.1));box-shadow:0 18px 44px rgba(0,0,0,.55)}' +
      '.lt-menu button{display:flex;width:100%;gap:10px;align-items:center;justify-content:space-between;padding:8px 10px;border:0;border-radius:6px;background:transparent;' +
        'color:var(--text-primary);font:500 13px var(--font-heading);cursor:pointer;text-align:left}' +
      '.lt-menu button:hover{background:var(--glass-fill-hover,rgba(255,255,255,.09))}.lt-menu kbd{color:var(--text-muted);font:11px var(--font-mono)}' +
      '#chart-container .lt-cur-ns,#chart-container .lt-cur-ns *,#chart-container.cur-cross:not(.drawing-mode-active) .lt-cur-ns,#chart-container.cur-cross:not(.drawing-mode-active) .lt-cur-ns *{cursor:ns-resize!important}' +
      '#chart-container .lt-cur-ew,#chart-container .lt-cur-ew *,#chart-container.cur-cross:not(.drawing-mode-active) .lt-cur-ew,#chart-container.cur-cross:not(.drawing-mode-active) .lt-cur-ew *{cursor:ew-resize!important}' +
      '.lt-buy{--lt-c:var(--tv-buy)}.lt-sell{--lt-c:var(--market-red)}.lt-tp{--lt-c:var(--tv-tp)}.lt-sl{--lt-c:var(--tv-sl)}' +
      /* TradingView: grab any order / target / stop by its line or its tag; the pointer is an up-down arrow over them and for the whole drag */
      '.lt-hit{position:absolute;left:0;right:var(--lt-axis,68px);top:-5px;height:10px;pointer-events:auto;touch-action:none}' +
      '.lt-tag[data-pgrip],.lt-tag[data-grip]{touch-action:none;user-select:none}' +
      '#chart-container .lt-hit.lt-hit.lt-hit,#chart-container .lt-tag[data-pgrip].lt-tag.lt-tag,#chart-container .lt-tag[data-pgrip].lt-tag.lt-tag *,' +
      '#chart-container .lt-tag[data-grip].lt-tag.lt-tag,#chart-container .lt-tag[data-grip].lt-tag.lt-tag *:not(input){cursor:ns-resize!important}' +
      '#chart-container .lt-tag[data-grip] input.lt-qty{cursor:text!important}' +
      '#chart-container.lt-dragging.lt-dragging.lt-dragging,#chart-container.lt-dragging.lt-dragging.lt-dragging *,body.lt-dragging{cursor:ns-resize!important;user-select:none}' +
      /* labels slide apart when two lines sit at the same price (the lines stay exact) */
      '.lt-grp,.lt-axis{transform:translateY(var(--lt-off,0px))}';
    document.head.appendChild(st);
  }

  function attach(o) {
    addStyle();
    var host = o.host, chart = o.chart, series = o.series, alive = true, raf = 0;
    if (global.getComputedStyle(host).position === 'static') host.style.position = 'relative';
    var layer = document.createElement('div'); layer.className = 'lt-layer'; host.appendChild(layer);
    var plus = document.createElement('button'); plus.type = 'button'; plus.className = 'lt-plus'; plus.textContent = '+'; plus.setAttribute('aria-label', 'Trade at this price');
    layer.appendChild(plus);
    var rowsEl = document.createElement('div'); layer.appendChild(rowsEl);
    var menu = null, draft = null, sig = '', els = [], lastY = null, plusY = null;
    var pdrag = null;   // an open position's TP / SL being dragged: { id, lvl: 'tp'|'sl', price, entry, long, qty, pos, saving }

    function axisW() { try { var w = chart.priceScale('right').width(); return w > 20 ? w : 68; } catch (e) { return 68; } }
    function y(p) { var v = series.priceToCoordinate(p); return v == null ? null : v; }
    function priceAt(py) { var p = series.coordinateToPrice(py); return p == null ? null : snap(p); }
    function lastPrice() { return Number(o.last && o.last()) || 0; }
    function sym() { return String(o.symbol()).toUpperCase(); }
    function canLimit() { var d = D(); return d.mode !== 'live' || (d.limitOrdersSupported && d.limitOrdersSupported()); }
    function toast(t, m, tone) { try { UI().toast(t, m, tone || 'info'); } catch (e) {} }

    /* ---------- draft ---------- */
    function newDraft(price) {
      var last = lastPrice();
      if (!(price > 0) || !(last > 0)) return;
      if (!D().getUser().loggedIn) { try { UI().openDialog('authDialogBackdrop'); } catch (e) {} return; }
      if (!canLimit()) { toast('Limit orders are not available', 'The server is not offering limit orders right now. Use the Trade panel for a market order.', 'error'); return; }
      var buy = price <= last;                                 // below the market = buy limit, above = sell (short) limit
      draft = { side: buy ? 'BUY' : 'SELL', entry: price, qty: 1,
                sl: snap(price * (buy ? 0.97 : 1.03)), tp: snap(price * (buy ? 1.05 : 0.95)) };
      closeMenu(); sig = ''; schedule();
    }
    function discard() { draft = null; sig = ''; }
    function confirm() {
      if (!draft) return;
      var d = draft, buy = d.side === 'BUY', msg = '';
      if (!(d.qty >= 1)) msg = 'Enter a quantity of at least 1.';
      else if (d.sl != null && (buy ? d.sl >= d.entry : d.sl <= d.entry)) msg = buy ? 'The stop must be below the order price for a buy.' : 'The stop must be above the order price for a sell.';
      else if (d.tp != null && (buy ? d.tp <= d.entry : d.tp >= d.entry)) msg = buy ? 'The target must be above the order price for a buy.' : 'The target must be below the order price for a sell.';
      if (msg) { toast('Check the order', msg, 'error'); return; }
      var busy = layer.querySelector('[data-ok]'); if (busy) busy.disabled = true;
      D().orders.place({ symbol: sym(), side: d.side, qty: Math.floor(d.qty), type: 'LIMIT', limit: d.entry, sl: d.sl == null ? '' : d.sl, tp: d.tp == null ? '' : d.tp }).then(function (r) {
        if (busy) busy.disabled = false;
        if (!r || !r.ok) { if (r && r.needsLogin) { try { UI().openDialog('authDialogBackdrop'); } catch (e) {} return; } toast('Order not placed', (r && r.error) || 'Something went wrong.', 'error'); return; }
        toast(r.pending ? 'Limit order placed' : 'Order filled', (d.side === 'BUY' ? 'Buy ' : 'Sell ') + d.qty + ' ' + sym() + ' @ ₹' + fmt(d.entry) + (r.pending ? ' - waiting for the price' : ''), 'success');
        try { UI().updateAuthHeaderUI(); } catch (e) {}
        discard();
      });
    }

    /* ---------- the rows to draw ---------- */
    function collect() {
      var rows = [], s = sym(), d = D();
      if (draft) {
        var b = draft.side === 'BUY', c = b ? 'lt-buy' : 'lt-sell';
        rows.push({ k: 'd-entry', cls: c, price: draft.entry, kind: 'entry', label: (b ? 'Buy' : 'Sell') + ' limit', draft: true });
        if (draft.tp != null) rows.push({ k: 'd-tp', cls: 'lt-tp', price: draft.tp, kind: 'tp', draft: true, pnl: (draft.tp - draft.entry) * draft.qty * (b ? 1 : -1) });
        if (draft.sl != null) rows.push({ k: 'd-sl', cls: 'lt-sl', price: draft.sl, kind: 'sl', draft: true, pnl: (draft.sl - draft.entry) * draft.qty * (b ? 1 : -1) });
      }
      (d.getPendingOrders ? d.getPendingOrders() : []).forEach(function (p) {
        if (p.symbol !== s || !(p.limit > 0)) return;
        var b = p.side !== 'SHORT';
        rows.push({ k: 'o' + p.id, cls: b ? 'lt-buy' : 'lt-sell', price: p.limit, kind: 'order', id: p.id, qty: p.qty, label: (b ? 'Buy' : 'Sell') + ' limit' });
        if (p.tp > 0) rows.push({ k: 'o' + p.id + 't', cls: 'lt-tp is-solid', price: p.tp, kind: 'plevel', lvl: 'tp', pending: true, id: p.id, qty: p.qty, entry: p.limit, long: b, pos: p });
        if (p.sl > 0) rows.push({ k: 'o' + p.id + 's', cls: 'lt-sl is-solid', price: p.sl, kind: 'plevel', lvl: 'sl', pending: true, id: p.id, qty: p.qty, entry: p.limit, long: b, pos: p });
      });
      (d.getPositions ? d.getPositions() : []).forEach(function (p) {
        if (p.symbol !== s) return;
        var b = p.side !== 'SHORT';
        rows.push({ k: 'p' + p.id, cls: b ? 'lt-buy' : 'lt-sell', price: p.entry, kind: 'pos', id: p.id, qty: p.qty, label: b ? 'Long' : 'Short', pos: p });
        if (p.tp > 0) rows.push({ k: 'p' + p.id + 't', cls: 'lt-tp is-solid', price: p.tp, kind: 'plevel', lvl: 'tp', id: p.id, qty: p.qty, entry: p.entry, long: b, pos: p });
        if (p.sl > 0) rows.push({ k: 'p' + p.id + 's', cls: 'lt-sl is-solid', price: p.sl, kind: 'plevel', lvl: 'sl', id: p.id, qty: p.qty, entry: p.entry, long: b, pos: p });
      });
      return rows;
    }

    function build(rows) {
      rowsEl.innerHTML = ''; els = [];
      var zoneTp, zoneSl, conn;
      var pzone = document.createElement('div'); pzone.className = 'lt-zone'; pzone.style.display = 'none'; rowsEl.appendChild(pzone);
      if (draft) {
        zoneTp = document.createElement('div'); zoneTp.className = 'lt-zone'; zoneTp.style.background = 'rgba(8,153,129,.16)'; rowsEl.appendChild(zoneTp);
        zoneSl = document.createElement('div'); zoneSl.className = 'lt-zone'; zoneSl.style.background = 'rgba(255,152,0,.13)'; rowsEl.appendChild(zoneSl);
        conn = document.createElement('div'); conn.className = 'lt-conn'; rowsEl.appendChild(conn);
      }
      rows.forEach(function (r) {
        var el = document.createElement('div'); el.className = 'lt-row ' + r.cls;
        var tag = '', dot = '';
        if (r.kind === 'entry') {
          tag = '<div class="lt-hit" data-grip="entry" title="Drag to move order"></div>' +
            '<div class="lt-grp"><button class="lt-btn lt-undo" data-undo title="Discard">' + IC('undo-2', 13) + '</button>' +
            '<button class="lt-btn lt-ok" data-ok title="Place the order">' + IC('check', 14) + '</button>' +
            '<div class="lt-tag" data-grip="entry" title="Drag to move order"><span class="lt-grip" data-grip="entry">' + IC('grip-vertical', 12) + '</span>' +
            '<input class="lt-qty" type="number" min="1" step="1" value="' + esc(draft.qty) + '" aria-label="Quantity" data-qty /><span>' + esc(r.label) + '</span></div></div>';
          dot = '<i class="lt-dot"></i>';
        } else if (r.kind === 'tp' || r.kind === 'sl') {
          var dHint = 'Drag to move ' + (r.kind === 'tp' ? 'target' : 'stop-loss');
          tag = '<div class="lt-hit" data-grip="' + r.kind + '" title="' + dHint + '"></div>' +
            '<div class="lt-grp"><button class="lt-btn" data-drop="' + r.kind + '" title="Remove">' + IC('minus', 13) + '</button>' +
            '<div class="lt-tag" data-grip="' + r.kind + '" title="' + dHint + '"><span class="lt-grip" data-grip="' + r.kind + '">' + IC('grip-vertical', 12) + '</span><span>' + esc(draft.qty) + '</span><span data-pnl>' + esc(money(r.pnl)) + '</span></div></div>';
          dot = '<i class="lt-dot"></i>';
        } else if (r.kind === 'order') {
          tag = '<div class="lt-grp"><div class="lt-tag"><span>' + esc(r.qty) + '</span><span>' + esc(r.label) + '</span><span data-cancel="' + esc(r.id) + '" style="cursor:pointer" title="Cancel this order">' + IC('x', 12) + '</span></div></div>';
        } else if (r.kind === 'plevel') {                       // open position's target / stop: drag the grip to move it
          var hint = 'Drag to move the ' + (r.lvl === 'tp' ? 'target' : 'stop-loss');
          var pend = r.pending ? ' data-ppend="1"' : '';
          tag = '<div class="lt-hit" data-pgrip="' + esc(r.lvl) + '" data-pid="' + esc(r.id) + '"' + pend + ' title="' + hint + '"></div>' +
            '<div class="lt-grp"><div class="lt-tag" data-pgrip="' + esc(r.lvl) + '" data-pid="' + esc(r.id) + '"' + pend + ' title="' + hint + '"><span class="lt-grip">' + IC('grip-vertical', 12) + '</span>' +
            '<span>' + esc(r.qty) + '</span><span data-pnl></span></div></div>';
        } else if (r.kind === 'ro') {                            // pending order's target / stop (read-only)
          tag = '<div class="lt-grp"><div class="lt-tag"><span>' + esc(r.qty) + '</span><span data-pnl></span></div></div>';
        } else if (r.kind === 'pos') {
          tag = '<div class="lt-grp"><div class="lt-tag"><span>' + esc(r.qty) + '</span><span data-ppnl></span><span data-close="' + esc(r.id) + '" style="cursor:pointer" title="Close the position at the market">' + IC('x', 12) + '</span></div></div>';
        } else {
          tag = '<div class="lt-grp"><div class="lt-tag"><span>' + esc(r.label) + '</span></div></div>';
        }
        el.innerHTML = '<div class="lt-line"></div>' + dot + tag + '<div class="lt-axis">' + esc(fmt(r.price)) + '</div>';
        rowsEl.appendChild(el);
        els.push({ r: r, el: el });
      });
      els.zoneTp = zoneTp; els.zoneSl = zoneSl; els.conn = conn; els.pzone = pzone;
    }

    var lastAxisW = 0;
    function layout() {
      var aw = axisW();
      if (aw !== lastAxisW) { lastAxisW = aw; layer.style.setProperty('--lt-axis', aw + 'px'); }
      els.forEach(function (it) {
        var r = it.r, py = y(r.price);
        if (r.draft && draft) { r.price = r.kind === 'entry' ? draft.entry : draft[r.kind]; py = y(r.price); }
        var active = !!(pdrag && r.kind === 'plevel' && pdrag.id === r.id && pdrag.lvl === r.lvl) ||
                     !!(drag && r.draft && drag.kind === r.kind);
        var lvlPrice = (pdrag && r.kind === 'plevel' && pdrag.id === r.id && pdrag.lvl === r.lvl) ? pdrag.price : r.price;
        if (pdrag && r.kind === 'plevel' && pdrag.id === r.id && pdrag.lvl === r.lvl) py = y(lvlPrice);
        if (active && drag && r.draft && drag.py != null) py = drag.py;
        if (active && pdrag && pdrag.py != null && !pdrag.saving) py = pdrag.py;
        if (it.el.classList.contains('is-active') !== active) it.el.classList.toggle('is-active', active);
        if (r.kind === 'plevel' || r.kind === 'ro') {             // quantity | profit / loss if this level is hit
          var lp = it.el.querySelector('[data-pnl]'), lv = (lvlPrice - r.entry) * r.qty * (r.long ? 1 : -1);
          if (lp) { var lt = money(lv); if (lp.textContent !== lt) lp.textContent = lt; }
          var ax = it.el.querySelector('.lt-axis'), at = fmt(lvlPrice); if (ax && ax.textContent !== at) ax.textContent = at;
        }
        if (r.draft && draft) {
          var dax = it.el.querySelector('.lt-axis'), dat = fmt(r.price);
          if (dax && dax.textContent !== dat) dax.textContent = dat;
          if (r.kind === 'tp' || r.kind === 'sl') {
            var pn = it.el.querySelector('[data-pnl]'), v = (draft[r.kind] - draft.entry) * draft.qty * (draft.side === 'BUY' ? 1 : -1);
            var pt = money(v); if (pn && pn.textContent !== pt) pn.textContent = pt;
          }
        }
        it.el.style.display = py == null ? 'none' : '';
        it.y = py;
        if (py != null) it.el.style.transform = 'translate3d(0,' + py.toFixed(1) + 'px,0)';
        if (r.kind === 'pos') {
          var info = D().getPositionPnl(r.pos), t = it.el.querySelector('[data-ppnl]');
          if (t) { var txt = money(info.pnl); if (t.textContent !== txt) t.textContent = txt; t.style.color = info.pnl >= 0 ? 'var(--market-green)' : 'var(--market-red)'; }
        }
      });
      if (draft && els.zoneTp) {
        var ye = drag && drag.kind === 'entry' && drag.py != null ? drag.py : y(draft.entry);
        var yt = drag && drag.kind === 'tp' && drag.py != null ? drag.py : (draft.tp != null ? y(draft.tp) : null);
        var ys = drag && drag.kind === 'sl' && drag.py != null ? drag.py : (draft.sl != null ? y(draft.sl) : null);
        function zone(z, a, b) { if (a == null || b == null) { z.style.display = 'none'; return; } z.style.display = ''; z.style.top = Math.min(a, b) + 'px'; z.style.height = Math.abs(a - b) + 'px'; }
        zone(els.zoneTp, ye, yt); zone(els.zoneSl, ye, ys);
        var ends = [ye, yt, ys].filter(function (v) { return v != null; });
        if (ends.length > 1) { els.conn.style.display = ''; els.conn.style.top = Math.min.apply(null, ends) + 'px'; els.conn.style.height = (Math.max.apply(null, ends) - Math.min.apply(null, ends)) + 'px'; }
        else els.conn.style.display = 'none';
      }
      spread();
      if (els.pzone) {                                          // the band between the entry and the level being dragged (TradingView)
        var ze = pdrag ? y(pdrag.entry) : null, zl = pdrag ? (pdrag.py != null && !pdrag.saving ? pdrag.py : y(pdrag.price)) : null;
        if (ze == null || zl == null) els.pzone.style.display = 'none';
        else {
          els.pzone.style.display = ''; els.pzone.style.top = Math.min(ze, zl) + 'px'; els.pzone.style.height = Math.abs(ze - zl) + 'px';
          els.pzone.style.background = pdrag.lvl === 'tp' ? 'rgba(8,153,129,.18)' : 'rgba(255,152,0,.15)';
        }
      }
      if (plusY != null && !drag && !pdrag) { plus.style.display = 'grid'; plus.style.top = plusY + 'px'; } else plus.style.display = 'none';
    }

    /* Labels that would overlap (two lines at the same price, or a line on the live price) are moved apart: one above,
       one below; the live-price label on the axis cannot move, so ours move around it. The line being dragged stays pinned
       under the pointer (--lt-off: 0px) while other labels spread cleanly around it and the live price. */
    var LABEL_H = 20;
    function spread() {
      var list = [];
      els.forEach(function (it) {
        if (it.y == null || it.el.style.display === 'none') return;
        var r = it.r;
        var isDragged = (drag && r.draft && r.kind === drag.kind) || (pdrag && r.kind === 'plevel' && r.id === pdrag.id && r.lvl === pdrag.lvl);
        list.push({ it: it, y0: it.y, y: it.y, fixed: isDragged });
      });
      if (list.length) {
        var ly = lastPrice() > 0 ? y(lastPrice()) : null;
        if (ly != null) list.push({ y0: ly, y: ly, fixed: true });
        for (var pass = 0; pass < 8; pass++) {
          list.sort(function (a, b) { return a.y - b.y; });
          var moved = false;
          for (var i = 1; i < list.length; i++) {
            var a = list[i - 1], b = list[i], gap = b.y - a.y;
            if (gap >= LABEL_H - 0.5) continue;
            moved = true;
            if (a.fixed && b.fixed) continue;
            if (a.fixed) b.y = a.y + LABEL_H;
            else if (b.fixed) a.y = b.y - LABEL_H;
            else { var mid = (a.y + b.y) / 2; a.y = mid - LABEL_H / 2; b.y = mid + LABEL_H / 2; }
          }
          if (!moved) break;
        }
      }
      list.forEach(function (e) {
        if (!e.it) return;
        var off = Math.round(e.y - e.y0) + 'px';
        if (e.it.el.style.getPropertyValue('--lt-off') !== off) e.it.el.style.setProperty('--lt-off', off);
      });
    }

    function frame() {
      raf = 0; if (!alive) return;
      if (draft && draft.follow && !drag) {                     // started from the Trade button: the entry stays on the live price
        var fp = lastPrice();
        if (fp > 0) { var se = snap(fp); if (se !== draft.entry) { draft.entry = se; sig = ''; } }
      } else if (draft) {                                       // the order type follows the price: below the last price = buy limit, above = sell limit
        var lp = lastPrice();
        if (lp > 0 && draft.entry !== lp) {
          var want = draft.entry < lp ? 'BUY' : 'SELL';
          if (want !== draft.side) {                            // crossed the market: swap the side and mirror the target / stop around the entry
            var wb = want === 'BUY';                              // target / stop go to their proper sides of the new entry (default 5% / 3%)
            if (draft.tp != null) draft.tp = snap(draft.entry * (wb ? 1.05 : 0.95));
            if (draft.sl != null) draft.sl = snap(draft.entry * (wb ? 0.97 : 1.03));
            draft.side = want; sig = '';
          }
        }
      }
      var rows = collect(), s = JSON.stringify(rows.map(function (r) { return [r.k, r.kind, r.label, r.qty, r.draft ? 0 : (pdrag && r.kind === 'plevel' && pdrag.id === r.id && pdrag.lvl === r.lvl ? pdrag.start : r.price)]; })) + (draft ? draft.side + '|' + (draft.tp != null ? 1 : 0) + '|' + (draft.sl != null ? 1 : 0) : '');   // never rebuild DOM on price moves during drag
      if (s !== sig) { sig = s; build(rows); }
      layout();
      raf = global.requestAnimationFrame(frame);                // cheap: only moves a few elements; keeps the lines glued to the price scale
    }
    function schedule() { if (!raf && alive) raf = global.requestAnimationFrame(frame); }

    /* ---------- crosshair & scroll lock while dragging (TradingView behaviour) ---------- */
    var savedCrosshair = null, savedInteract = null;
    function plotBounds(rect) {
      var th = 28;
      try { th = chart.timeScale().height() || 28; } catch (x) {}
      return { w: Math.max(0, rect.width - axisW()), h: Math.max(0, rect.height - th) };
    }
    function syncCrosshairToPointer(cx, cy) {
      if (!isFinite(cx) || !isFinite(cy)) return;
      try {
        var rect = host.getBoundingClientRect(), b = plotBounds(rect);
        var px = cx - rect.left, py = cy - rect.top;
        if (px < 0 || px > b.w || py < 0 || py > b.h) return;
        var under = null;
        layer.classList.add('lt-passthrough');
        try { under = document.elementFromPoint(cx, cy); } finally { layer.classList.remove('lt-passthrough'); }
        if (under && host.contains(under)) {
          under.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, cancelable: true, clientX: cx, clientY: cy, view: global }));
        }
        if (chart.setCrosshairPosition) {
          var p = series.coordinateToPrice(py);
          var t = chart.timeScale().coordinateToTime ? chart.timeScale().coordinateToTime(px) : null;
          if (p != null && t != null) chart.setCrosshairPosition(p, t, series);
        }
      } catch (x) {}
    }
    function hideCrosshair() {
      if (savedCrosshair) return;
      try {
        var cur = (chart.options() || {}).crosshair || {};
        var vl = cur.vertLine || {}, hl = cur.horzLine || {};
        savedCrosshair = {
          vertLine: { visible: vl.visible !== false, labelVisible: vl.labelVisible !== false },
          horzLine: { visible: hl.visible !== false, labelVisible: hl.labelVisible !== false }
        };
        chart.applyOptions({
          crosshair: {
            vertLine: { visible: false, labelVisible: false },
            horzLine: { visible: false, labelVisible: false }
          }
        });
        if (typeof chart.clearCrosshairPosition === 'function') chart.clearCrosshairPosition();
      } catch (x) {}
    }
    function restoreCrosshair(ev) {
      if (!savedCrosshair) return;
      var prev = savedCrosshair;
      savedCrosshair = null;
      try { chart.applyOptions({ crosshair: prev }); } catch (x) {}
      if (ev) syncCrosshairToPointer(ev.clientX, ev.clientY);
    }
    function lockChart(on) {
      try {
        if (on) {
          if (savedInteract) return;
          var o0 = chart.options() || {};
          savedInteract = { handleScroll: o0.handleScroll !== undefined ? o0.handleScroll : true, handleScale: o0.handleScale !== undefined ? o0.handleScale : true };
          chart.applyOptions({ handleScroll: false, handleScale: false });
        } else if (savedInteract) {
          var s0 = savedInteract; savedInteract = null;
          chart.applyOptions(s0);
        }
      } catch (x) {}
    }

    /* ---------- interaction ---------- */
    var drag = null;
    function calcGrabOffset(el, curPrice, clientY, rect) {
      var curY = y(curPrice);
      if (curY == null) return 0;
      var row = el.closest('.lt-row'), off = 0;
      if (row && el.closest('.lt-grp')) off = parseFloat(row.style.getPropertyValue('--lt-off')) || 0;
      var go = (clientY - rect.top) - (curY + off);
      return Math.max(-14, Math.min(14, go));
    }
    layer.addEventListener('pointerdown', function (e) {
      if (e.button != null && e.button !== 0) return;
      if (e.target.closest('input, button, [data-cancel], [data-close]')) return;
      var pg = e.target.closest('[data-pgrip]');
      if (pg && !(pdrag && pdrag.saving)) {                      // grab an open position's target / stop
        var pid = pg.getAttribute('data-pid'), lvl = pg.getAttribute('data-pgrip');
        var pend = pg.getAttribute('data-ppend') === '1';
        var pos = (pend ? (D().getPendingOrders ? D().getPendingOrders() : []) : (D().getPositions ? D().getPositions() : [])).find(function (x) { return String(x.id) === String(pid); });
        if (!pos || !(pos[lvl] > 0)) return;
        e.preventDefault(); e.stopPropagation();
        var rect = host.getBoundingClientRect(), b = plotBounds(rect);
        pdrag = { id: pos.id, pending: pend, lvl: lvl, price: pos[lvl], start: pos[lvl], entry: pend ? pos.limit : pos.entry, long: pos.side !== 'SHORT', qty: pos.qty, pos: pos,
                  grabOffset: calcGrabOffset(pg, pos[lvl], e.clientY, rect), rect: rect, maxY: Math.max(4, b.h - 2), py: y(pos[lvl]) };
        hideCrosshair(); lockChart(true); dragCursor(true); layout(); return;
      }
      var g = e.target.closest('[data-grip]'); if (!g || !draft) return;
      var kind = g.getAttribute('data-grip'), curP = kind === 'entry' ? draft.entry : draft[kind];
      if (!(curP > 0)) return;
      e.preventDefault(); e.stopPropagation();
      var rect2 = host.getBoundingClientRect(), b2 = plotBounds(rect2);
      if (kind === 'entry') draft.follow = false;                 // the user took the entry: it stays where they put it
      drag = { kind: kind, grabOffset: calcGrabOffset(g, curP, e.clientY, rect2), rect: rect2, maxY: Math.max(4, b2.h - 2), py: y(curP) };
      hideCrosshair(); lockChart(true); dragCursor(true); layout();
    });
    function moveDrag(e) {
      var active = pdrag && !pdrag.saving ? pdrag : drag;
      if (!active) return;
      var py = Math.max(2, Math.min(active.maxY, (e.clientY - active.rect.top) - active.grabOffset));
      var pp = priceAt(py);
      active.py = py;
      if (pp != null && pp > 0) {
        if (pdrag && !pdrag.saving) pdrag.price = pp;
        else if (drag && draft) draft[drag.kind] = pp;
      }
    }
    function dragCursor(on) {
      var box = host.closest('#chart-container') || host;
      box.classList.toggle('lt-dragging', on); document.body.classList.toggle('lt-dragging', on);
    }
    // track at document level so dragging never breaks if the pointer leaves the tag or crosses a DOM rebuild
    document.addEventListener('pointermove', moveDrag, true);
    function endDrag(e) {
      if (!drag && !(pdrag && !pdrag.saving)) return;
      if (drag) { drag = null; }
      dragCursor(false); lockChart(false); restoreCrosshair(e);
      if (!pdrag || pdrag.saving) return;
      var d = pdrag;
      d.py = null;
      if (Math.abs(d.price - d.start) < TICK / 2) { pdrag = null; return; }       // a click on the grip, not a move
      d.saving = true;
      var sl = d.lvl === 'sl' ? d.price : d.pos.sl, tp = d.lvl === 'tp' ? d.price : d.pos.tp;
      var save = d.pending ? D().orders.setOrderLevels(d.id, d.lvl === 'sl' ? d.price : null, d.lvl === 'tp' ? d.price : null) : D().orders.setLevels(d.id, sl, tp);
      save.then(function (r) {
        pdrag = null; sig = '';
        if (r && r.ok) toast((d.lvl === 'tp' ? 'Target' : 'Stop-loss') + ' moved', sym() + ' ' + (d.lvl === 'tp' ? 'TP' : 'SL') + ' @ ₹' + fmt(d.price), 'success');
        else toast('Not moved', (r && r.error) || 'The server did not accept the new level.', 'error');
        try { global.dispatchEvent(new Event('leverage:orders')); } catch (x) {}
      }, function () { pdrag = null; sig = ''; toast('Not moved', 'Network error - try again.', 'error'); });
    }
    document.addEventListener('pointerup', endDrag, true); document.addEventListener('pointercancel', endDrag, true);
    layer.addEventListener('mousemove', function (e) {
      if (!e.isTrusted || drag || pdrag) return;
      if (e.target.closest('.lt-hit, .lt-tag')) syncCrosshairToPointer(e.clientX, e.clientY);
    });
    layer.addEventListener('click', function (e) {
      var t = e.target;
      if (t.closest('[data-undo]')) { discard(); return; }
      if (t.closest('[data-ok]')) { confirm(); return; }
      var dr = t.closest('[data-drop]'); if (dr && draft) { draft[dr.getAttribute('data-drop')] = null; sig = ''; return; }
      var ca = t.closest('[data-cancel]');
      if (ca) { D().orders.cancel(ca.getAttribute('data-cancel')).then(function (r) { toast(r && r.ok ? 'Order cancelled' : 'Could not cancel', r && r.ok ? 'The reserved funds are back in your balance.' : ((r && r.error) || ''), r && r.ok ? 'success' : 'error'); }); return; }
      var cl = t.closest('[data-close]');
      if (cl) { D().orders.close(cl.getAttribute('data-close')).then(function (r) { toast(r && r.ok ? 'Position closed' : 'Could not close', r && r.ok ? 'P&L ' + money(r.pnl || 0) : ((r && r.error) || ''), r && r.ok ? 'success' : 'error'); try { UI().updateAuthHeaderUI(); } catch (x) {} }); }
    });
    layer.addEventListener('input', function (e) {
      if (e.target.matches('[data-qty]') && draft) draft.qty = Math.max(0, Math.floor(Number(e.target.value)) || 0);
    });

    function closeMenu() { if (menu) { menu.remove(); menu = null; } }
    function openMenu(px, py) {
      closeMenu();
      var price = priceAt(py), last = lastPrice(); if (price == null || !(last > 0)) return;
      var buy = price < last;
      menu = document.createElement('div'); menu.className = 'lt-menu';
      menu.innerHTML = '<button type="button" data-go><span>' + (buy ? 'Buy' : 'Sell') + ' 1 ' + esc(sym()) + ' @ ' + esc(fmt(price)) + ' limit</span><kbd>' + (buy ? 'Alt+Shift+B' : 'Alt+Shift+S') + '</kbd></button>';
      var w = host.clientWidth, h = host.clientHeight;
      menu.style.left = Math.min(px, w - 260) + 'px'; menu.style.top = Math.min(py, h - 50) + 'px';
      menu.querySelector('[data-go]').addEventListener('click', function () { newDraft(price); });
      layer.appendChild(menu);
    }
    host.addEventListener('contextmenu', function (e) {
      if (e.defaultPrevented) return;
      var rect = host.getBoundingClientRect(); e.preventDefault();
      openMenu(e.clientX - rect.left, e.clientY - rect.top);
    });
    host.addEventListener('mousemove', function (e) {
      if (!e.isTrusted) return;
      var rect = host.getBoundingClientRect(), x = e.clientX - rect.left, py = e.clientY - rect.top;
      plusY = (x >= host.clientWidth - axisW() - 4 && !draft && !drag && !pdrag) ? py : null; if (!raf) layout();
    });
    function axisCursor(e) {                                   // TradingView: up-down arrow on the price axis, left-right arrow on the time axis
      if (!e.isTrusted) return;
      var rect = host.getBoundingClientRect(), x = e.clientX - rect.left, py = e.clientY - rect.top, th = 28;
      try { th = chart.timeScale().height() || 28; } catch (x2) {}
      var onPrice = x >= host.clientWidth - axisW(), onTime = py >= host.clientHeight - th && !onPrice;
      host.classList.toggle('lt-cur-ns', onPrice); host.classList.toggle('lt-cur-ew', onTime);
    }
    host.addEventListener('mousemove', axisCursor);
    host.addEventListener('mouseleave', function () { plusY = null; host.classList.remove('lt-cur-ns', 'lt-cur-ew'); if (!raf) layout(); });
    plus.addEventListener('click', function (e) { e.stopPropagation(); openMenu(host.clientWidth - axisW() - 260, plusY); });
    chart.subscribeCrosshairMove(function (p) { if (p && p.point) lastY = p.point.y; });
    function docDown(e) { if (menu && !e.target.closest('.lt-menu')) closeMenu(); }
    function docKey(e) {
      if (e.key === 'Escape') { if (menu) closeMenu(); else if (draft) discard(); return; }
      if (!e.altKey || !e.shiftKey || /input|textarea|select/i.test((e.target && e.target.tagName) || '')) return;
      var k = e.key.toLowerCase(), py = lastY, p = py == null ? null : priceAt(py), last = lastPrice();
      if ((k === 'b' || k === 's') && p != null && last > 0) {
        e.preventDefault();
        if (k === 'b' && p < last || k === 's' && p > last) newDraft(p); else toast('Pick another price', k === 'b' ? 'A buy limit must be below the last price.' : 'A sell limit must be above the last price.', 'info');
      }
    }
    function onOrders() { sig = ''; }
    document.addEventListener('pointerdown', docDown, true); document.addEventListener('keydown', docKey);
    global.addEventListener('leverage:orders', onOrders);
    schedule();                                                 // also draws existing pending orders / positions

    return {
      /* the Trade button: put the order lines on the chart at the current price (quietly does nothing when signed out / no limit orders) */
      startDraft: function () {
        var last = lastPrice();
        if (draft || !(last > 0) || !D().getUser().loggedIn || !canLimit()) return;
        newDraft(snap(last));
        if (draft) { draft.side = 'BUY'; draft.follow = true; }     // sits on the live price (a market-style order) until the entry line is dragged
      },
      destroy: function () {
      alive = false; if (raf) global.cancelAnimationFrame(raf);
      drag = null; pdrag = null; dragCursor(false); lockChart(false); restoreCrosshair();
      document.removeEventListener('pointerdown', docDown, true); document.removeEventListener('keydown', docKey);
      document.removeEventListener('pointermove', moveDrag, true); document.removeEventListener('pointerup', endDrag, true); document.removeEventListener('pointercancel', endDrag, true);
      global.removeEventListener('leverage:orders', onOrders);
      layer.remove();
    } };
  }

  global.LEVERAGE_CHART_TRADING = { attach: attach };
})(window);
