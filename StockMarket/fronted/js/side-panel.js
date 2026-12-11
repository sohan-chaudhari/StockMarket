/* ==========================================================
   LEVERAGE — SHARED SIDE PANEL: Watchlist + Top Movers
   One component, used by every page that shows a watchlist
   (Dashboard, Overview, ...). Pages never write their own copy.

   Page contract (see UI_RULEBOOK.md §11):
     <div class="bento-wrapper">
       <div class="dash-main"> ...page content... </div>
       <div class="dash-side-spacer" aria-hidden="true"></div>
       <aside class="dash-side"> (+ optional slide-over sheet) </aside>
       <aside class="ui-rail"></aside>
     </div>
     LEVERAGE_SIDEPANEL.init({ activeSymbol: 'TCS' });   // activeSymbol optional

   Features: pinned (fixed) panel on >= 1200px, TradingView-style table
   (Symbol / Last / Chg / Chg%), Gainers | Losers | Volume tabs, cap filter,
   hover-only watchlist stars, and a shadcn/ui-style Resizable handle that
   splits the two lists (remembered between visits).
   ========================================================== */
(function (global) {
  var D, UI;
  var mode = 'gainers';
  var cap = 'ALL';
  var activeSymbol = null;
  var onWatchlistChange = null;
  var syncSplit = null;
  var clampSplit = null;  // set by initResize: keeps the split valid when the list changes
  var onSelect = null;   // pages that stay put (chart) handle row clicks themselves
  var wlTab = (function () { try { return global.localStorage.getItem('lv_wl_tab') || 'all'; } catch (e) { return 'all'; } })();
  function escHtml(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }

  function capItem(val, label, on) {
    return '<button type="button" class="ui-dropdown-item' + (on ? ' is-active' : '') + '" role="menuitemradio" aria-checked="' + (on ? 'true' : 'false') + '" data-cap-opt="' + val + '">' +
      '<span>' + label + '</span><span class="ui-dropdown-check"><svg data-icon="check" data-size="14"></svg></span></button>';
  }

  var PANEL_HTML =
    '<section class="ui-card bento-watchlist wl-split-section">' +
      '<div class="panel-head wl-panel-head">' +
        '<h3 class="panel-title">Watchlist <span class="panel-count" id="watchlistCount">0</span></h3>' +
        '<a class="panel-link" href="watchlist.html" title="Make folders and manage your watchlist">Manage</a>' +
      '</div>' +
      '<div class="wl-tabs" id="wlTabs" role="tablist" aria-label="Watchlist folders" hidden></div>' +
      '<div class="wl-half-scroll ui-scroll" id="panelWatchlist"></div>' +
      /* shadcn/ui "Resizable" handle (horizontal): drag, or focus + arrow keys */
      '<div class="resize-handle" id="sideResizeHandle" role="separator" aria-orientation="horizontal" ' +
           'aria-label="Resize Watchlist and Top Movers" aria-controls="panelWatchlist" ' +
           'aria-valuemin="0" aria-valuemax="100" aria-valuenow="50" tabindex="0" data-separator="inactive">' +
        '<div class="resize-grip"></div>' +
      '</div>' +
      '<div class="panel-head movers-panel-head">' +
        '<h3 class="panel-title">Top Movers</h3>' +
        '<div class="ui-popover-wrap">' +
          '<button type="button" class="cap-pill-btn" id="capFilterBtn" aria-expanded="false" aria-haspopup="menu">' +
            '<span id="capFilterLabel">All Cap</span>' +
            '<svg data-icon="chevrons-up-down" data-size="12"></svg>' +
          '</button>' +
          '<div class="ui-popover ui-dropdown cap-popover" id="capFilterPopover" data-open="false" role="menu">' +
            capItem('ALL', 'All Cap', true) + capItem('Large', 'Large Cap') + capItem('Mid', 'Mid Cap') + capItem('Small', 'Small Cap') +
          '</div>' +
        '</div>' +
      '</div>' +
      '<div class="movers-controls-bar">' +
        '<button type="button" class="movers-pill is-active" data-movers-mode="gainers">Gainers</button>' +
        '<button type="button" class="movers-pill" data-movers-mode="losers">Losers</button>' +
        '<button type="button" class="movers-pill" data-movers-mode="volume">Volume</button>' +
      '</div>' +
      '<div class="movers-half-scroll ui-scroll" id="panelMovers"></div>' +
    '</section>';

  /* ---------- rows ---------- */
  function tickerBox(symbol) {
    if (D && D.logoHtml) return D.logoHtml(symbol);
    return '<span class="ticker-avatar" aria-hidden="true">' + String(symbol || '').charAt(0) + '</span>';
  }
  function fmtVol(v) {
    return v >= 10000000 ? (v / 10000000).toFixed(2) + ' Cr'
         : v >= 100000 ? (v / 100000).toFixed(2) + ' L'
         : UI.fmtNum(v, 0);
  }
  function buildRows(items, showVolume) {
    var wl = D.getWatchlist();
    var head =
      '<div class="mr-head" role="row">' +
        '<span class="mr-cell-sym">Symbol</span>' +
        '<span class="mr-num">Last</span>' +
        '<span class="mr-num mr-chg">' + (showVolume ? 'Vol' : 'Chg') + '</span>' +
        '<span class="mr-num">Chg%</span>' +
        '<span aria-hidden="true"></span>' +
      '</div>';
    return head + items.map(function (s) {
      var pct = D.pctChange(s);
      var up = pct >= 0;
      var tone = up ? 'ui-text-green' : 'ui-text-red';
      var chg = s.price - s.prevClose;
      var starred = wl.indexOf(s.symbol) >= 0;
      return (
        '<div class="market-row' + (s.symbol === activeSymbol ? ' is-current' : '') + '" role="row" tabindex="0" data-ticker="' + s.symbol + '">' +
          '<span class="mr-cell-sym">' +
            tickerBox(s.symbol) +
            '<span class="dash-row-sym mr-sym-text">' + s.symbol + '</span>' +
          '</span>' +
          '<span class="mr-num mr-last">' + UI.fmtNum(s.price) + '</span>' +
          (showVolume
            ? '<span class="mr-num mr-chg ui-text-secondary">' + fmtVol(s.volume) + '</span>'
            : '<span class="mr-num mr-chg ' + tone + '">' + (up ? '+' : '') + UI.fmtNum(chg) + '</span>') +
          '<span class="mr-num ' + tone + '">' + (up ? '+' : '') + pct.toFixed(2) + '%</span>' +
          '<button type="button" class="ui-btn ui-btn--ghost ui-btn--icon-sm wl-star-btn' + (starred ? ' is-starred' : '') + '" data-star="' + s.symbol + '" aria-pressed="' + starred + '" aria-label="' + (starred ? 'Remove ' : 'Add ') + s.symbol + (starred ? ' from' : ' to') + ' watchlist">' +
            global.LEVERAGE_ICONS.svg('bookmark', 14) +
          '</button>' +
        '</div>'
      );
    }).join('');
  }

  function refresh() {
    /* folder tabs: only shown once the user has made a folder (Watchlist page) */
    var folders = (D.getFolders && D.getFolders()) || [];
    if (wlTab !== 'all' && !folders.some(function (f) { return String(f.id) === String(wlTab); })) wlTab = 'all';
    var tabsEl = document.getElementById('wlTabs');
    if (tabsEl) {
      tabsEl.hidden = !folders.length;
      tabsEl.innerHTML = folders.length
        ? [{ id: 'all', name: 'All' }].concat(folders).map(function (f) {
            var on = String(f.id) === String(wlTab);
            return '<button type="button" class="wl-tab' + (on ? ' is-active' : '') + '" role="tab" aria-selected="' + on + '" data-wl-tab="' + escHtml(f.id) + '">' + escHtml(f.name) + '</button>';
          }).join('')
        : '';
    }
    var tabFolder = wlTab === 'all' ? null : folders.find(function (f) { return String(f.id) === String(wlTab); });
    var wlSymbols = tabFolder ? tabFolder.tickers : D.getWatchlist();
    var count = document.getElementById('watchlistCount');
    if (count) count.textContent = wlSymbols.length;

    var wlItems = wlSymbols.map(function (sym) { return D.findInstrument(sym); });
    document.getElementById('panelWatchlist').innerHTML = wlItems.length
      ? buildRows(wlItems, false)
      : '<div class="ui-empty" style="padding:16px;"><p>' + (tabFolder ? 'No stocks in this folder yet. Add some on the Watchlist page.' : 'Watchlist is empty. Star any stock below.') + '</p></div>';

    var pool = D.moversList(mode === 'gainers' ? 'gainers' : mode === 'losers' ? 'losers' : 'volume', cap);

    document.getElementById('capFilterLabel').textContent = cap === 'ALL' ? 'All Cap' : cap + ' Cap';
    document.querySelectorAll('#capFilterPopover [data-cap-opt]').forEach(function (opt) {
      var on = opt.getAttribute('data-cap-opt') === cap;
      opt.classList.toggle('is-active', on);
      opt.setAttribute('aria-checked', on ? 'true' : 'false');
    });
    document.getElementById('panelMovers').innerHTML = pool.length
      ? buildRows(pool.slice(0, 8), mode === 'volume')
      : '<div class="ui-empty" style="padding:16px;"><p>No stocks in this cap filter.</p></div>';

    // The Watchlist list is never taller than its own rows (TradingView-style: no blank gap under the last symbol)
    var panelEl = document.querySelector('.bento-watchlist'), wlEl = document.getElementById('panelWatchlist');
    if (panelEl && wlEl) {
      var contentH = 0;
      for (var ci = 0; ci < wlEl.children.length; ci++) contentH += wlEl.children[ci].offsetHeight;
      if (contentH > 0) panelEl.style.setProperty('--wl-content-h', contentH + 'px');
      if (clampSplit) clampSplit();
    }

    document.querySelectorAll('.bento-watchlist .market-row').forEach(function (row) {
      row.addEventListener('click', function (e) {
        if (e.target.closest('.wl-star-btn')) return;
        var sym = row.getAttribute('data-ticker');
        if (onSelect) { onSelect(sym); return; }
        window.location.href = 'overview.html?ticker=' + encodeURIComponent(sym);
      });
      row.addEventListener('keydown', function (e) {
        if (e.key === 'Enter' && !e.target.closest('.wl-star-btn')) row.click();
      });
    });
    document.querySelectorAll('.bento-watchlist .wl-star-btn').forEach(function (btn) {
      btn.addEventListener('click', function (e) {
        e.stopPropagation();
        var sym = btn.getAttribute('data-star');
        UI.watchlistClick(btn, sym, function (s2, added) {          // folders exist -> "Save to" menu, else a plain star
          refresh();
          if (onWatchlistChange) onWatchlistChange(s2, added);
        });
      });
    });
  }

  /* ---------- fixed placement ----------
     The panel is position: fixed; it takes its left edge and width from the empty
     spacer that holds the right column in the grid. The nav pill is centred over the
     main column so it never covers the panel. */
  function place() {
    var side = document.querySelector('.dash-side');
    var spacer = document.querySelector('.dash-side-spacer');
    var root = document.documentElement;
    if (!side || !spacer) return;
    if (global.matchMedia('(min-width: 1200px)').matches) {
      var r = spacer.getBoundingClientRect();
      side.style.left = Math.round(r.left) + 'px';
      side.style.width = Math.round(r.width) + 'px';
      /* how far the panel stops short of the tool strip: the Trade / Calendar / ... sheet runs on across that gap */
      var rail = document.querySelector('.ui-rail'), rr = rail ? rail.getBoundingClientRect() : null;
      var sr = side.getBoundingClientRect(), edge = sr.width > 0 ? sr.right : r.right;   // the panel's real right edge (rounded box), or the spacer's while it is hidden
      if (rr && rr.width > 0 && (sr.width > 0 || r.width > 0)) root.style.setProperty('--sheet-rail-gap', Math.min(190, Math.max(0, Math.ceil(rr.left - edge))) + 'px');   // ceil: a sub-pixel overshoot hides under the strip, a shortfall would show as a hairline gap; capped (190) so on huge monitors, where the page is centred far from the strip, the sheet does not stretch absurdly wide
      else root.style.removeProperty('--sheet-rail-gap');
      /* publish the panel's box so the Trade / Option Chain sheet can open exactly over it */
      var wrapEl = document.querySelector('.bento-wrapper[data-side]');
      if (wrapEl && wrapEl.getAttribute('data-side') === 'open' && r.width > 0) {
        root.style.setProperty('--sheet-left', Math.round(r.left) + 'px');
        root.style.setProperty('--sheet-w', Math.round(r.width) + 'px');
      } else {
        root.style.removeProperty('--sheet-left'); root.style.removeProperty('--sheet-w');
      }
      var main = document.querySelector('.dash-main');
      var m = main ? main.getBoundingClientRect() : null;
      if (m) root.style.setProperty('--pill-center', Math.round(m.left + m.width / 2) + 'px');
    } else {
      side.style.left = '';
      side.style.width = '';
      root.style.removeProperty('--sheet-left'); root.style.removeProperty('--sheet-w');
      root.style.removeProperty('--sheet-rail-gap');
      root.style.removeProperty('--pill-center');
    }
  }

  /* ---------- Resizable split (shadcn/ui Resizable pattern) ----------
     Drag the handle, or focus it and use ArrowUp/ArrowDown (Shift = bigger steps,
     Home/End = min/max, Enter or double-click = reset). Remembered. >= 1200px only. */
  function initResize() {
    var panel = document.querySelector('.bento-watchlist');
    var handle = document.getElementById('sideResizeHandle');
    var wlList = document.getElementById('panelWatchlist');
    var mvList = document.getElementById('panelMovers');
    if (!panel || !handle || !wlList || !mvList) return;
    var KEY = 'leverage_wl_list_h_v1';
    var wide = global.matchMedia('(min-width: 1200px)');
    var current = null;

    function rowPx() { return parseFloat(getComputedStyle(panel).getPropertyValue('--mr-row')) || 38; }
    function headPx() { return parseFloat(getComputedStyle(panel).getPropertyValue('--mr-head')) || 28; }
    function bounds() {
      /* Full range, like TradingView: all the way up (Watchlist shows only its title, Top Movers
         gets the whole panel) down to the point where only the "Top Movers" title is left below
         the Watchlist (its tabs and list are pushed out of view). A short list can't go past its
         own last symbol. */
      var bar = document.getElementById('globalPnlBar');
      var panelH = panel.getBoundingClientRect().height;
      // the panel is shortest at the top of the page, so size for that
      var shortest = Math.min(panelH, global.innerHeight - 142 - (bar ? bar.offsetHeight : 48));
      var moversHead = panel.querySelector('.movers-panel-head');
      var above = wlList.getBoundingClientRect().top - panel.getBoundingClientRect().top;
      var cs = getComputedStyle(handle);
      var handleOuter = handle.offsetHeight + (parseFloat(cs.marginTop) || 0) + (parseFloat(cs.marginBottom) || 0);
      var room = shortest - above - handleOuter - (moversHead ? moversHead.offsetHeight : 44);
      var content = parseFloat(panel.style.getPropertyValue('--wl-content-h')) || Infinity;
      var max = Math.max(0, Math.min(room, content));
      return { min: 0, max: max, room: Math.max(0, room), content: content, visible: panelH > 0 };
    }
    function apply(h, save) {
      var b = bounds();
      if (!b.visible) return;                      // never clamp while the panel is hidden (it would collapse to 0)
      h = Math.round(Math.min(b.max, Math.max(b.min, h)));
      current = h;
      panel.style.setProperty('--wl-list-h', h + 'px');
      handle.setAttribute('aria-valuenow', String(b.max > b.min ? Math.round((h - b.min) / (b.max - b.min) * 100) : 50));
      if (save) { try { localStorage.setItem(KEY, String(h)); } catch (e) {} }
    }
    /* No size chosen yet: open half and half (Watchlist never taller than its own rows). */
    function fitDefault() {
      var b = bounds();
      if (!b.visible) return;
      var h = Math.min(isFinite(b.content) ? b.content : Infinity, Math.floor(b.room / 2));
      panel.style.setProperty('--wl-list-h', Math.max(0, Math.round(h)) + 'px');
      handle.setAttribute('aria-valuenow', '50');
    }
    function reset() {
      current = null;
      pending = null;
      try { localStorage.removeItem(KEY); } catch (e) {}
      fitDefault();
    }

    /* Your last size is restored as soon as the panel is actually on screen. */
    var pending = null;
    try { var sv = parseFloat(localStorage.getItem(KEY)); if (isFinite(sv) && sv >= 0) pending = sv; } catch (e) {}
    function sync() {
      if (!wide.matches || !bounds().visible) return;
      if (pending != null) { var v = pending; pending = null; apply(v, false); }
      else if (current != null) apply(current, false);
      else fitDefault();
    }
    syncSplit = sync;
    sync();

    var startY = 0, startH = 0;
    handle.addEventListener('pointerdown', function (e) {
      if (!wide.matches) return;
      e.preventDefault();
      startY = e.clientY;
      startH = wlList.getBoundingClientRect().height;
      handle.setPointerCapture(e.pointerId);
      handle.setAttribute('data-separator', 'active');
      document.body.classList.add('is-resizing');
    });
    handle.addEventListener('pointermove', function (e) {
      if (handle.getAttribute('data-separator') !== 'active') return;
      apply(startH + (e.clientY - startY), false);
    });
    function endDrag(e) {
      if (handle.getAttribute('data-separator') !== 'active') return;
      handle.setAttribute('data-separator', 'inactive');
      document.body.classList.remove('is-resizing');
      if (current != null) apply(current, true);
      try { handle.releasePointerCapture(e.pointerId); } catch (err) {}
    }
    handle.addEventListener('pointerup', endDrag);
    handle.addEventListener('pointercancel', endDrag);
    handle.addEventListener('lostpointercapture', endDrag);
    handle.addEventListener('dblclick', reset);
    handle.addEventListener('keydown', function (e) {
      if (!wide.matches) return;
      var base = wlList.getBoundingClientRect().height;
      var step = e.shiftKey ? rowPx() * 3 : rowPx();
      var b = bounds();
      if (e.key === 'ArrowUp') apply(base - step, true);
      else if (e.key === 'ArrowDown') apply(base + step, true);
      else if (e.key === 'Home') apply(b.min, true);
      else if (e.key === 'End') apply(b.max, true);
      else if (e.key === 'Enter') reset();
      else return;
      e.preventDefault();
    });
    global.addEventListener('resize', function () { global.requestAnimationFrame(sync); });
    // list got shorter (symbol removed): pull the handle up so no blank gap is left
    clampSplit = sync;
  }

  /* ---------- init ---------- */
  function init(opts) {
    opts = opts || {};
    D = global.LEVERAGE_DATA;
    UI = global.LEVERAGE_UI;
    activeSymbol = opts.activeSymbol || null;
    onWatchlistChange = opts.onWatchlistChange || null;
    onSelect = opts.onSelect || null;
    if (D.use) D.use('movers');                                      // live mode: movers come from the socket push (REST only as fallback)

    var side = document.querySelector('.dash-side');
    if (!side) return null;
    if (!side.querySelector('.bento-watchlist')) side.insertAdjacentHTML('afterbegin', PANEL_HTML);
    if (global.LEVERAGE_ICONS) global.LEVERAGE_ICONS.hydrate(side);
    var tabsHost = document.getElementById('wlTabs');                // folder tabs (shown when the user has folders)
    if (tabsHost) tabsHost.addEventListener('click', function (e) {
      var b = e.target.closest('[data-wl-tab]'); if (!b) return;
      wlTab = b.getAttribute('data-wl-tab');
      try { global.localStorage.setItem('lv_wl_tab', wlTab); } catch (err) {}
      refresh();
    });
    global.addEventListener('leverage:watchlist', function () { refresh(); });   // folders / stars changed (Watchlist page, sign-in, another panel)

    // Gainers | Losers | Volume
    document.querySelectorAll('[data-movers-mode]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        mode = btn.getAttribute('data-movers-mode');
        document.querySelectorAll('[data-movers-mode]').forEach(function (b) { b.classList.toggle('is-active', b === btn); });
        refresh();
      });
    });
    // All / Large / Mid / Small cap
    var capBtn = document.getElementById('capFilterBtn');
    var capPop = document.getElementById('capFilterPopover');
    capBtn.addEventListener('click', function (e) {
      e.stopPropagation();
      var open = capPop.getAttribute('data-open') === 'true';
      capPop.setAttribute('data-open', open ? 'false' : 'true');
      capBtn.setAttribute('aria-expanded', open ? 'false' : 'true');
    });
    capPop.querySelectorAll('[data-cap-opt]').forEach(function (opt) {
      opt.addEventListener('click', function () {
        cap = opt.getAttribute('data-cap-opt');
        capPop.setAttribute('data-open', 'false');
        capBtn.setAttribute('aria-expanded', 'false');
        refresh();
      });
    });
    document.addEventListener('click', function (e) {
      if (!capPop.contains(e.target) && e.target !== capBtn) {
        capPop.setAttribute('data-open', 'false');
        capBtn.setAttribute('aria-expanded', 'false');
      }
    });

    refresh();
    place();
    global.addEventListener('resize', place);
    global.addEventListener('load', place);
    if (document.fonts && document.fonts.ready) document.fonts.ready.then(place);
    initResize();
    D.onTick(refresh);

    return {
      refresh: refresh,
      setActive: function (sym) { activeSymbol = sym; refresh(); }
    };
  }


  /* ---------- show / hide + width (pages with data-rail-watchlist on <body>) ----------
     One rail button shows or hides the panel; a vertical handle between the page and the
     panel resizes it. State is remembered for this tab only, so the panel never opens or
     closes by itself. Used by the Chart and Overview pages. */
  function initToggle() {
    var wrap = document.querySelector('.bento-wrapper[data-side]');
    var btn = document.querySelector('button[data-rail-watchlist]');
    var spacer = document.querySelector('.dash-side-spacer');
    var side = document.querySelector('.dash-side');
    if (!wrap || !spacer || !side) return null;

    var h = document.getElementById('sideVHandle');
    if (!h) {
      h = document.createElement('div');
      h.id = 'sideVHandle'; h.className = 'side-vhandle';
      h.setAttribute('role', 'separator'); h.setAttribute('aria-orientation', 'vertical');
      h.setAttribute('aria-label', 'Resize page and watchlist');
      h.setAttribute('aria-valuemin', '280'); h.setAttribute('aria-valuemax', '640');
      h.setAttribute('tabindex', '0'); h.setAttribute('data-separator', 'inactive');
      h.innerHTML = '<div class="side-vgrip"></div>';
      side.parentNode.insertBefore(h, side.nextSibling);
    }

    var SKEY = 'leverage_side_open_v1', WKEY = 'leverage_ch_side_w_v1', MIN = 280, MAX = 640;
    var wide = global.matchMedia('(min-width: 1200px)');

    function setSide(open) {
      wrap.setAttribute('data-side', open ? 'open' : 'closed');
      if (btn) btn.setAttribute('aria-pressed', open ? 'true' : 'false');
      try { sessionStorage.setItem(SKEY, open ? '1' : '0'); } catch (e) {}
      global.dispatchEvent(new Event('resize'));   // re-place the panel, refit any chart
    }
    if (btn) btn.addEventListener('click', function () { setSide(wrap.getAttribute('data-side') !== 'open'); });
    var keep = null; try { keep = sessionStorage.getItem(SKEY); } catch (e) {}
    if (keep === '1' && wide.matches) setSide(true);

    function curW() { return spacer.getBoundingClientRect().width; }
    function place() {
      var on = wide.matches && wrap.getAttribute('data-side') === 'open';
      h.style.display = on ? 'flex' : 'none';
      if (!on) return;
      h.style.left = Math.round(spacer.getBoundingClientRect().left - 6) + 'px';
      h.setAttribute('aria-valuenow', String(Math.round(curW())));
    }
    function limit() { return Math.min(MAX, Math.floor(wrap.getBoundingClientRect().width * 0.55)); }
    function apply(w, save) {
      w = Math.round(Math.max(MIN, Math.min(limit(), w)));
      wrap.style.setProperty('--side-w', w + 'px');
      if (save) { try { localStorage.setItem(WKEY, String(w)); } catch (e) {} }
      global.dispatchEvent(new Event('resize'));
    }
    function reset() { wrap.style.removeProperty('--side-w'); try { localStorage.removeItem(WKEY); } catch (e) {} global.dispatchEvent(new Event('resize')); }
    var saved = null; try { saved = parseFloat(localStorage.getItem(WKEY)); } catch (e) {}
    if (saved > 0) wrap.style.setProperty('--side-w', Math.max(MIN, Math.min(MAX, saved)) + 'px');

    var startX = 0, startW = 0, last = null;
    h.addEventListener('pointerdown', function (e) {
      e.preventDefault(); startX = e.clientX; startW = curW(); last = startW;
      h.setPointerCapture(e.pointerId); h.setAttribute('data-separator', 'active'); document.body.classList.add('is-resizing-v');
    });
    h.addEventListener('pointermove', function (e) {
      if (h.getAttribute('data-separator') !== 'active') return;
      last = startW - (e.clientX - startX); apply(last, false);
    });
    function end(e) {
      if (h.getAttribute('data-separator') !== 'active') return;
      h.setAttribute('data-separator', 'inactive'); document.body.classList.remove('is-resizing-v');
      apply(last, true); try { h.releasePointerCapture(e.pointerId); } catch (x) {}
    }
    h.addEventListener('pointerup', end); h.addEventListener('pointercancel', end);
    h.addEventListener('dblclick', reset);
    h.addEventListener('keydown', function (e) {
      var step = e.shiftKey ? 60 : 20, w = curW();
      if (e.key === 'ArrowLeft') apply(w + step, true);
      else if (e.key === 'ArrowRight') apply(w - step, true);
      else if (e.key === 'Home') apply(MIN, true);
      else if (e.key === 'End') apply(MAX, true);
      else if (e.key === 'Enter') reset();
      else return;
      e.preventDefault();
    });
    global.addEventListener('resize', function () { global.requestAnimationFrame(place); });
    new MutationObserver(place).observe(wrap, { attributes: true, attributeFilter: ['data-side'] });
    place();
    return { set: setSide };
  }

  global.LEVERAGE_SIDEPANEL = { init: init, initToggle: initToggle };
})(window);
