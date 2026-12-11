/* ==========================================
   MULTI-CHART SHELL CONTROLLER (Phase 2)
   Manages 1..2 (mobile) or 1..4 (desktop)
   isolated stock.html?embed=1 panes + 1 shared WS
   ========================================== */
(function () {
  'use strict';

  var STORAGE_KEY = 'leverage_multichart_state';
  var MOBILE_BREAKPOINT = 768;
  var DEFAULT_TICKERS = ['RELIANCE', 'NIFTY', 'HDFCBANK', 'TCS'];
  var VALID_LAYOUTS = ['2v', '2h', '3', '4'];

  var gridEl = document.getElementById('mcGrid');
  var searchWrap = document.getElementById('mcSearchWrap');
  var searchInput = document.getElementById('mcSearchInput');
  var searchClearBtn = document.getElementById('mcSearchClearBtn');
  var searchTargetPill = document.getElementById('mcSearchTargetPill');
  var searchDropdown = document.getElementById('mcSearchDropdown');
  var livePill = document.getElementById('mcLivePill');
  var liveText = document.getElementById('mcLiveText');
  var toastEl = document.getElementById('mcToast');
  var twoHLabel = document.getElementById('mc2hLabel');
  var searchSelectedIdx = -1;

  var state = {
    layout: '2v',
    activePane: 0,
    maximizedPaneId: null,
    syncRange: false,
    syncSymbol: false,
    syncCrosshair: false,
    colRatio: 0.5,
    rowRatio: 0.5,
    panes: []
  };

  // Map paneId -> { id, el, iframe, ticker, range }
  var paneFrames = {};
  var nextPaneSeq = 1;
  var toastTimer = null;
  window._mcLivePrices = window._mcLivePrices || {};
  window._mcPosFocusTicker = null;

  function isMobileViewport() {
    return window.innerWidth <= MOBILE_BREAKPOINT;
  }

  function maxChartsForDevice() {
    return isMobileViewport() ? 2 : 4;
  }

  function cleanTicker(t) {
    return String(t || '').trim().toUpperCase().replace(/\.(NS|BO)$/i, '');
  }

  function escapeHtml(s) {
    var d = document.createElement('div');
    d.textContent = String(s || '');
    return d.innerHTML;
  }

  function layoutCount(layout) {
    if (layout === '3') return 3;
    if (layout === '4') return 4;
    return 2;
  }

  function normalizeLayoutForDevice(layout) {
    var l = VALID_LAYOUTS.indexOf(layout) !== -1 ? layout : (isMobileViewport() ? '2h' : '2v');
    if (isMobileViewport()) {
      return '2h';
    }
    return l;
  }

  function showToast(msg) {
    if (!toastEl) return;
    toastEl.textContent = msg;
    toastEl.classList.add('visible');
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(function () {
      toastEl.classList.remove('visible');
    }, 2600);
  }

  function pickDefaultTicker(existingPanes) {
    var used = {};
    (existingPanes || []).forEach(function (p) {
      if (p && p.ticker) used[cleanTicker(p.ticker)] = true;
    });
    for (var i = 0; i < DEFAULT_TICKERS.length; i++) {
      if (!used[DEFAULT_TICKERS[i]]) return DEFAULT_TICKERS[i];
    }
    return DEFAULT_TICKERS[(existingPanes ? existingPanes.length : 0) % DEFAULT_TICKERS.length];
  }

  function buildInitialState() {
    var params = new URLSearchParams(window.location.search);
    var urlLayout = params.get('layout');
    var hasUrlSeed = !!(urlLayout || params.get('t1') || params.get('ticker'));

    var loaded = null;
    try {
      var raw = localStorage.getItem(STORAGE_KEY);
      if (raw) loaded = JSON.parse(raw);
    } catch (e) {}

    var targetLayout = normalizeLayoutForDevice(
      urlLayout || (loaded && loaded.layout) || (isMobileViewport() ? '2h' : '2v')
    );
    var count = Math.min(maxChartsForDevice(), layoutCount(targetLayout));

    var panes = [];
    if (hasUrlSeed) {
      var savedPanes = (loaded && Array.isArray(loaded.panes)) ? loaded.panes : [];
      for (var i = 1; i <= count; i++) {
        var t = cleanTicker(params.get('t' + i) || (i === 1 ? params.get('ticker') : ''));
        var r = params.get('r' + i) || (i === 1 ? params.get('range') : '');
        if (!t && savedPanes[i - 1] && savedPanes[i - 1].ticker) {
          var cand = cleanTicker(savedPanes[i - 1].ticker);
          var dup = panes.some(function (p) { return p.ticker === cand; });
          if (!dup) {
            t = cand;
            if (!r) r = savedPanes[i - 1].range;
          }
        }
        panes.push({
          id: 'p' + (nextPaneSeq++),
          ticker: t || pickDefaultTicker(panes),
          range: r || 'ALL'
        });
      }
    } else if (loaded && Array.isArray(loaded.panes) && loaded.panes.length) {
      for (var j = 0; j < count; j++) {
        var saved = loaded.panes[j];
        panes.push({
          id: 'p' + (nextPaneSeq++),
          ticker: cleanTicker(saved && saved.ticker) || pickDefaultTicker(panes),
          range: (saved && saved.range) || 'ALL'
        });
      }
    } else {
      for (var k = 0; k < count; k++) {
        panes.push({
          id: 'p' + (nextPaneSeq++),
          ticker: pickDefaultTicker(panes),
          range: 'ALL'
        });
      }
    }

    state.syncRange = !!(loaded && loaded.syncRange);
    state.syncSymbol = !!(loaded && loaded.syncSymbol);
    state.syncCrosshair = !!(loaded && loaded.syncCrosshair);
    state.colRatio = (loaded && typeof loaded.colRatio === 'number' && loaded.colRatio >= 0.2 && loaded.colRatio <= 0.8) ? loaded.colRatio : 0.5;
    state.rowRatio = (loaded && typeof loaded.rowRatio === 'number' && loaded.rowRatio >= 0.2 && loaded.rowRatio <= 0.8) ? loaded.rowRatio : 0.5;

    if (hasUrlSeed && panes.length > 1) {
      if (state.syncRange && !params.get('r2')) {
        panes.forEach(function (p, idx) { if (idx > 0) p.range = panes[0].range; });
      }
      if (state.syncSymbol && !params.get('t2')) {
        panes.forEach(function (p, idx) { if (idx > 0) p.ticker = panes[0].ticker; });
      }
    }

    state.layout = targetLayout;
    state.panes = panes;
    state.activePane = Math.min(
      (!hasUrlSeed && loaded && typeof loaded.activePane === 'number' ? loaded.activePane : 0),
      Math.max(0, panes.length - 1)
    );
  }

  function saveState() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify({
        layout: state.layout,
        activePane: state.activePane,
        syncRange: state.syncRange,
        syncSymbol: state.syncSymbol,
        syncCrosshair: state.syncCrosshair,
        colRatio: state.colRatio,
        rowRatio: state.rowRatio,
        panes: state.panes.map(function (p) { return { ticker: p.ticker, range: p.range }; })
      }));
    } catch (e) {}
  }

  function syncUrlParams() {
    try {
      var u = new URL(window.location.href);
      u.searchParams.set('layout', state.layout);
      for (var i = 1; i <= 4; i++) {
        u.searchParams.delete('t' + i);
        u.searchParams.delete('r' + i);
      }
      state.panes.forEach(function (p, idx) {
        u.searchParams.set('t' + (idx + 1), p.ticker);
        u.searchParams.set('r' + (idx + 1), p.range);
      });
      window.history.replaceState(null, '', u.pathname + u.search);
    } catch (e) {}
  }

  function paneIframeUrl(pane) {
    return 'stock.html?ticker=' + encodeURIComponent(pane.ticker) +
      '&range=' + encodeURIComponent(pane.range || 'ALL') +
      '&embed=1&pane=' + encodeURIComponent(pane.id);
  }

  function updateGridTrackSizes() {
    if (!gridEl) return;
    var splitV = document.getElementById('mcSplitV');
    var splitH = document.getElementById('mcSplitH');
    var disableSplits = isMobileViewport() || !!state.maximizedPaneId;
    if (disableSplits) {
      gridEl.style.gridTemplateColumns = '';
      gridEl.style.gridTemplateRows = '';
      if (splitV) splitV.style.display = 'none';
      if (splitH) splitH.style.display = 'none';
      return;
    }

    var colPct = (state.colRatio * 100).toFixed(2) + '%';
    var rowPct = (state.rowRatio * 100).toFixed(2) + '%';

    if (state.layout === '2v') {
      gridEl.style.gridTemplateColumns = colPct + ' 1fr';
      gridEl.style.gridTemplateRows = '1fr';
      if (splitV) { splitV.style.display = 'block'; splitV.style.left = colPct; }
      if (splitH) splitH.style.display = 'none';
    } else if (state.layout === '2h') {
      gridEl.style.gridTemplateColumns = '1fr';
      gridEl.style.gridTemplateRows = rowPct + ' 1fr';
      if (splitV) splitV.style.display = 'none';
      if (splitH) { splitH.style.display = 'block'; splitH.style.top = rowPct; splitH.style.left = '0'; splitH.style.right = '0'; splitH.style.width = ''; }
    } else if (state.layout === '3') {
      gridEl.style.gridTemplateColumns = colPct + ' 1fr';
      gridEl.style.gridTemplateRows = rowPct + ' 1fr';
      if (splitV) { splitV.style.display = 'block'; splitV.style.left = colPct; }
      if (splitH) {
        splitH.style.display = 'block';
        splitH.style.top = rowPct;
        splitH.style.left = colPct;
        splitH.style.right = '0';
        splitH.style.width = 'auto';
      }
    } else if (state.layout === '4') {
      gridEl.style.gridTemplateColumns = colPct + ' 1fr';
      gridEl.style.gridTemplateRows = rowPct + ' 1fr';
      if (splitV) { splitV.style.display = 'block'; splitV.style.left = colPct; }
      if (splitH) { splitH.style.display = 'block'; splitH.style.top = rowPct; splitH.style.left = '0'; splitH.style.right = '0'; splitH.style.width = ''; }
    }
  }

  function updateLayoutUI() {
    if (twoHLabel) {
      twoHLabel.textContent = isMobileViewport() ? '2' : '2H';
    }
    if (gridEl) {
      gridEl.classList.remove('layout-2v', 'layout-2h', 'layout-3', 'layout-4');
      gridEl.classList.add('layout-' + state.layout);
      gridEl.classList.toggle('has-maximized', !!state.maximizedPaneId);
    }
    document.querySelectorAll('.mc-layout-btn').forEach(function (btn) {
      btn.classList.toggle('active', btn.getAttribute('data-layout') === state.layout);
    });
    updateGridTrackSizes();
    updateSyncUI();
  }

  function updateSyncUI() {
    var btnRange = document.getElementById('mcSyncRangeBtn');
    var btnSym = document.getElementById('mcSyncSymbolBtn');
    var btnCross = document.getElementById('mcSyncCrosshairBtn');
    if (btnRange) btnRange.classList.toggle('active', !!state.syncRange);
    if (btnSym) btnSym.classList.toggle('active', !!state.syncSymbol);
    if (btnCross) btnCross.classList.toggle('active', !!state.syncCrosshair);
    updateSearchTargetUI();
  }

  function syncAllPanesToRange(range, exceptPaneId) {
    if (!range) return;
    state.panes.forEach(function (p) {
      if (p.id === exceptPaneId) return;
      p.range = range;
      var ref = paneFrames[p.id];
      if (ref && ref.iframe && ref.iframe.contentWindow) {
        try {
          ref.iframe.contentWindow.postMessage({
            type: 'mc_set_range',
            range: range
          }, window.location.origin);
        } catch (e) {}
      }
    });
    saveState();
    syncUrlParams();
  }

  function syncAllPanesToTicker(ticker, exceptPaneId) {
    var clean = cleanTicker(ticker);
    if (!clean) return;
    state.panes.forEach(function (p) {
      if (p.id === exceptPaneId) return;
      if (p.ticker === clean) return;
      p.ticker = clean;
      var ref = paneFrames[p.id];
      if (ref && ref.iframe) {
        ref.iframe.src = paneIframeUrl(p);
      }
    });
    subscribeAllPanesToWS();
    updateActiveBorder();
    saveState();
    syncUrlParams();
  }

  function updateSearchTargetUI() {
    var ap = state.panes[state.activePane];
    var tkr = (ap && ap.ticker) ? cleanTicker(ap.ticker) : 'RELIANCE';
    var isAll = !!state.syncSymbol;
    if (searchTargetPill) {
      searchTargetPill.textContent = isAll ? ('ALL \u00b7 ' + tkr) : ('P' + (state.activePane + 1) + ' \u00b7 ' + tkr);
      searchTargetPill.classList.toggle('is-all', isAll);
    }
    if (searchInput) {
      if (isMobileViewport()) {
        searchInput.placeholder = (isAll ? 'All: ' : ('P' + (state.activePane + 1) + ': ')) + tkr;
      } else {
        searchInput.placeholder = isAll ? 'Change all charts... (/)' : 'Search symbol... (/)';
      }
    }
  }

  function broadcastOpenPanes() {
    var summary = state.panes.map(function (p, i) {
      return { id: p.id, slot: i + 1, ticker: cleanTicker(p.ticker) };
    });
    broadcastToPanes({
      type: 'mc_open_panes',
      panes: summary
    });
  }

  function updateActiveBorder() {
    state.panes.forEach(function (p, idx) {
      var ref = paneFrames[p.id];
      if (!ref) return;
      var isActive = (idx === state.activePane);
      ref.el.classList.toggle('active', isActive);
      ref.el.classList.toggle('mc-maximized', state.maximizedPaneId === p.id);
      if (ref.iframe && ref.iframe.contentWindow) {
        try {
          ref.iframe.contentWindow.postMessage({
            type: 'mc_active_state',
            active: isActive
          }, window.location.origin);
        } catch (e) {}
      }
    });
    updateSearchTargetUI();
    broadcastOpenPanes();
  }

  function subscribeAllPanesToWS() {
    if (!window.DashboardWS) return;
    var tickers = state.panes.map(function (p) { return p.ticker; }).filter(Boolean);
    if (tickers.length) {
      window.DashboardWS.addTickers(tickers);
    }
  }

  function renderGrid() {
    if (!gridEl) return;

    // Remove frames no longer in state.panes
    var keepIds = {};
    state.panes.forEach(function (p) { keepIds[p.id] = true; });
    Object.keys(paneFrames).forEach(function (id) {
      if (!keepIds[id]) {
        if (paneFrames[id].el && paneFrames[id].el.parentNode) {
          paneFrames[id].el.parentNode.removeChild(paneFrames[id].el);
        }
        delete paneFrames[id];
      }
    });

    // Create missing frames and order existing ones cleanly without reloading live iframes
    var splitAnchor = document.getElementById('mcSplitV') || document.getElementById('mcSplitH') || null;
    state.panes.forEach(function (pane, idx) {
      var ref = paneFrames[pane.id];
      if (!ref) {
        var wrap = document.createElement('div');
        wrap.className = 'mc-pane';
        wrap.setAttribute('data-pane-id', pane.id);
        wrap.setAttribute('data-slot', String(idx));

        var iframe = document.createElement('iframe');
        iframe.src = paneIframeUrl(pane);
        iframe.title = pane.ticker + ' Chart';
        iframe.loading = 'eager';
        wrap.appendChild(iframe);

        ref = { id: pane.id, el: wrap, iframe: iframe };
        paneFrames[pane.id] = ref;
        gridEl.insertBefore(wrap, splitAnchor);
      } else {
        ref.el.setAttribute('data-slot', String(idx));
        if (!ref.el.parentNode) {
          gridEl.insertBefore(ref.el, splitAnchor);
        }
      }
    });

    updateLayoutUI();
    updateActiveBorder();
    subscribeAllPanesToWS();
    saveState();
    syncUrlParams();
  }

  function exitToSingleChart(paneIdx) {
    var target = state.panes[paneIdx != null ? paneIdx : state.activePane] || state.panes[0];
    var ticker = (target && target.ticker) || 'RELIANCE';
    var range = (target && target.range) || 'ALL';
    window.location.href = 'stock.html?ticker=' + encodeURIComponent(ticker) + '&range=' + encodeURIComponent(range);
  }

  function setLayout(newLayout) {
    if (newLayout === '1') {
      exitToSingleChart(state.activePane);
      return;
    }

    var normalized = normalizeLayoutForDevice(newLayout);
    var targetCount = Math.min(maxChartsForDevice(), layoutCount(normalized));

    state.maximizedPaneId = null;
    state.layout = normalized;

    var activeRef = state.panes[state.activePane] || state.panes[0];
    while (state.panes.length < targetCount) {
      state.panes.push({
        id: 'p' + (nextPaneSeq++),
        ticker: (state.syncSymbol && activeRef && activeRef.ticker) ? activeRef.ticker : pickDefaultTicker(state.panes),
        range: (state.syncRange && activeRef && activeRef.range) ? activeRef.range : 'ALL'
      });
    }
    if (state.panes.length > targetCount) {
      state.panes = state.panes.slice(0, targetCount);
    }
    if (state.activePane >= state.panes.length) {
      state.activePane = Math.max(0, state.panes.length - 1);
    }

    renderGrid();
  }

  function changeActivePaneTicker(rawTicker) {
    var clean = cleanTicker(rawTicker);
    if (!clean) return;
    var pane = state.panes[state.activePane];
    if (!pane) return;
    pane.ticker = clean;
    var ref = paneFrames[pane.id];
    if (ref && ref.iframe) {
      ref.iframe.src = paneIframeUrl(pane);
    }
    if (state.syncSymbol) {
      syncAllPanesToTicker(clean, pane.id);
      return;
    }
    subscribeAllPanesToWS();
    updateActiveBorder();
    saveState();
    syncUrlParams();
  }

  function closePaneById(paneId) {
    if (state.panes.length <= 2) {
      // Closing 1 of 2 panes returns cleanly to single-chart mode on the surviving pane
      var remainingIdx = state.panes.findIndex(function (p) { return p.id !== paneId; });
      exitToSingleChart(remainingIdx >= 0 ? remainingIdx : 0);
      return;
    }

    var idx = state.panes.findIndex(function (p) { return p.id === paneId; });
    if (idx === -1) return;

    state.panes.splice(idx, 1);
    if (state.maximizedPaneId === paneId) {
      state.maximizedPaneId = null;
    }
    if (state.activePane >= state.panes.length) {
      state.activePane = state.panes.length - 1;
    }

    if (state.panes.length === 2) {
      state.layout = isMobileViewport() ? '2h' : '2v';
    } else if (state.panes.length === 3) {
      state.layout = '3';
    }
    renderGrid();
  }

  function toggleMaximizeById(paneId) {
    if (state.maximizedPaneId === paneId) {
      state.maximizedPaneId = null;
    } else {
      state.maximizedPaneId = paneId;
      var idx = state.panes.findIndex(function (p) { return p.id === paneId; });
      if (idx !== -1) state.activePane = idx;
    }
    updateLayoutUI();
    updateActiveBorder();

    // Notify child panes of maximize state
    state.panes.forEach(function (p) {
      var ref = paneFrames[p.id];
      if (!ref || !ref.iframe || !ref.iframe.contentWindow) return;
      try {
        ref.iframe.contentWindow.postMessage({
          type: 'mc_maximize_state',
          maximized: state.maximizedPaneId === p.id
        }, window.location.origin);
      } catch (e) {}
    });
  }

  /* ===================== SHARED WEBSOCKET RELAY ===================== */
  function broadcastToPanes(payload) {
    state.panes.forEach(function (p) {
      var ref = paneFrames[p.id];
      if (!ref || !ref.iframe || !ref.iframe.contentWindow) return;
      try {
        ref.iframe.contentWindow.postMessage(payload, window.location.origin);
      } catch (e) {}
    });
  }

  var _lastPosJson = null;
  function broadcastPositionsToPanes(positions) {
    var list = Array.isArray(positions) ? positions : [];
    var sig = JSON.stringify(list.map(function (p) {
      return [p.id, p.ticker, p.position_type, p.entry_price, p.take_profit, p.stop_loss];
    }));
    if (sig === _lastPosJson) return;
    _lastPosJson = sig;
    broadcastToPanes({
      type: 'mc_positions_data',
      positions: list
    });
  }
  window._onPositionsUpdated = broadcastPositionsToPanes;

  function updatePositionsFilterUI(mode, ticker) {
    var btnThis = document.getElementById('mcPosFilterThis');
    var btnAll = document.getElementById('mcPosFilterAll');
    var lblThis = document.getElementById('mcPosFilterThisLabel');
    if (lblThis) lblThis.textContent = ticker ? ('This Chart (' + ticker + ')') : 'This Chart';
    if (btnThis) btnThis.classList.toggle('active', mode === 'this');
    if (btnAll) btnAll.classList.toggle('active', mode === 'all');
  }

  window.setPositionsFilter = function (mode) {
    var tkr = window._mcPosFocusTicker || window.currentTicker || null;
    if (mode === 'this' && tkr) {
      window._positionsTickerFilter = tkr;
      updatePositionsFilterUI('this', tkr);
    } else {
      window._positionsTickerFilter = null;
      updatePositionsFilterUI('all', tkr);
    }
    if (typeof window.renderOpenPositions === 'function') {
      window.renderOpenPositions();
    }
  };

  window.addEventListener('dashboard_price_update', function (evt) {
    if (!evt || !evt.detail) return;
    if (evt.detail.prices && typeof evt.detail.prices === 'object') {
      Object.keys(evt.detail.prices).forEach(function (k) {
        var entry = evt.detail.prices[k];
        var val = typeof entry === 'number'
          ? entry
          : (entry && (entry.current || entry.ltp || entry.price || entry.close));
        if (val > 0) {
          window._mcLivePrices[cleanTicker(k)] = Number(val);
        }
      });
    }
    broadcastToPanes({
      type: 'mc_price_update',
      prices: evt.detail.prices,
      serverTs: evt.detail.serverTs
    });
  });

  window.addEventListener('dashboard_market_status', function (evt) {
    if (!evt || !evt.detail) return;
    broadcastToPanes({
      type: 'mc_market_status',
      detail: evt.detail
    });
  });

  setInterval(function () {
    if (!livePill || !liveText || !window.DashboardWS) return;
    var ok = window.DashboardWS.isConnected();
    livePill.classList.toggle('offline', !ok);
    liveText.textContent = ok ? 'Live' : 'Reconnecting';
  }, 2000);

  /* ===================== CHILD IFRAME MESSAGE BRIDGE ===================== */
  window.addEventListener('message', function (evt) {
    if (evt.origin !== window.location.origin) return;
    var msg = evt.data;
    if (!msg || typeof msg !== 'object') return;

    var paneId = msg.paneId || '';
    var paneIdx = state.panes.findIndex(function (p) { return p.id === paneId; });

    switch (msg.type) {
      case 'mc_pane_ready':
      case 'mc_subscribe':
        if (msg.tickers && msg.tickers.length && window.DashboardWS) {
          window.DashboardWS.addTickers(msg.tickers);
        } else if (msg.ticker && window.DashboardWS) {
          window.DashboardWS.addTickers([msg.ticker]);
        }
        if (msg.type === 'mc_pane_ready' && paneIdx !== -1) {
          var readyRef = paneFrames[paneId];
          if (readyRef && readyRef.iframe && readyRef.iframe.contentWindow) {
            try {
              readyRef.iframe.contentWindow.postMessage({
                type: 'mc_active_state',
                active: paneIdx === state.activePane
              }, window.location.origin);
              readyRef.iframe.contentWindow.postMessage({
                type: 'mc_open_panes',
                panes: state.panes.map(function (p, i) {
                  return { id: p.id, slot: i + 1, ticker: cleanTicker(p.ticker) };
                })
              }, window.location.origin);
              if (Array.isArray(window.openPositions)) {
                readyRef.iframe.contentWindow.postMessage({
                  type: 'mc_positions_data',
                  positions: window.openPositions
                }, window.location.origin);
              }
            } catch (e) {}
          }
        }
        break;

      case 'mc_pane_focus':
        closeTopSearch();
        state.panes.forEach(function (p) {
          if (p.id === paneId) return;
          var oRef = paneFrames[p.id];
          if (oRef && oRef.iframe && oRef.iframe.contentWindow) {
            try { oRef.iframe.contentWindow.postMessage({ type: 'mc_close_menus' }, window.location.origin); } catch (e) {}
          }
        });
        if (paneIdx !== -1 && state.activePane !== paneIdx) {
          state.activePane = paneIdx;
          updateActiveBorder();
          saveState();
        }
        break;

      case 'mc_ticker_changed':
        if (paneIdx !== -1 && msg.ticker) {
          var nextTkr = cleanTicker(msg.ticker);
          state.panes[paneIdx].ticker = nextTkr;
          if (msg.range) state.panes[paneIdx].range = msg.range;
          state.activePane = paneIdx;
          if (state.syncSymbol) {
            syncAllPanesToTicker(nextTkr, paneId);
          } else {
            subscribeAllPanesToWS();
            updateActiveBorder();
            saveState();
            syncUrlParams();
          }
        }
        break;

      case 'mc_range_changed':
        if (paneIdx !== -1 && msg.range) {
          state.panes[paneIdx].range = msg.range;
          if (state.syncRange) {
            syncAllPanesToRange(msg.range, paneId);
          } else {
            saveState();
            syncUrlParams();
          }
        }
        break;

      case 'mc_crosshair_move':
        if (state.syncCrosshair && msg.epochSec != null) {
          state.panes.forEach(function (p) {
            if (p.id === paneId) return;
            var ref = paneFrames[p.id];
            if (!ref || !ref.iframe || !ref.iframe.contentWindow) return;
            try {
              ref.iframe.contentWindow.postMessage({
                type: 'mc_crosshair_move',
                epochSec: msg.epochSec
              }, window.location.origin);
            } catch (e) {}
          });
        }
        break;

      case 'mc_crosshair_clear':
        if (state.syncCrosshair) {
          state.panes.forEach(function (p) {
            if (p.id === paneId) return;
            var ref = paneFrames[p.id];
            if (!ref || !ref.iframe || !ref.iframe.contentWindow) return;
            try {
              ref.iframe.contentWindow.postMessage({ type: 'mc_crosshair_clear' }, window.location.origin);
            } catch (e) {}
          });
        }
        break;

      case 'mc_toggle_maximize':
        if (paneId) toggleMaximizeById(paneId);
        break;

      case 'mc_close_pane':
        if (paneId) closePaneById(paneId);
        break;

      case 'mc_open_trade': {
        var tradeTkr = cleanTicker(msg.ticker || (state.panes[paneIdx] && state.panes[paneIdx].ticker) || '');
        if (!tradeTkr) break;
        if (paneIdx !== -1 && state.activePane !== paneIdx) {
          state.activePane = paneIdx;
          updateActiveBorder();
        }
        window.currentTicker = tradeTkr;
        window.lastLivePrice = (msg.price > 0 ? Number(msg.price) : 0) || window._mcLivePrices[tradeTkr] || 0;
        var hasToken = false;
        try { hasToken = !!sessionStorage.getItem('token'); } catch (e) {}
        if (!hasToken) {
          var signInBtn = document.getElementById('signInRedirectBtn');
          if (signInBtn) signInBtn.href = 'login.html?redirect=' + encodeURIComponent(window.location.href);
          var signInModal = document.getElementById('signInPromptModal');
          if (signInModal) {
            signInModal.classList.add('visible');
          } else if (typeof window.showTradeModal === 'function') {
            window.showTradeModal(msg.defaultType || 'LONG');
          }
          break;
        }
        if (typeof window.showTradeModal === 'function') {
          window.showTradeModal(msg.defaultType || 'LONG');
        }
        break;
      }

      case 'mc_open_positions': {
        var posTkr = cleanTicker(msg.ticker || (state.panes[paneIdx] && state.panes[paneIdx].ticker) || '');
        if (paneIdx !== -1 && state.activePane !== paneIdx) {
          state.activePane = paneIdx;
          updateActiveBorder();
        }
        window.currentTicker = posTkr || window.currentTicker;
        window._mcPosFocusTicker = posTkr || null;
        window._positionsTickerFilter = posTkr || null;
        updatePositionsFilterUI(posTkr ? 'this' : 'all', posTkr);
        var posPanel = document.getElementById('openPositionsPanel');
        if (posPanel) {
          posPanel.style.display = 'block';
          if (typeof window.loadOpenPositions === 'function') window.loadOpenPositions();
          if (typeof window.loadClosedPositions === 'function') window.loadClosedPositions();
          if (typeof window.renderOpenPositions === 'function') window.renderOpenPositions();
        }
        break;
      }

      case 'mc_open_news': {
        var newsTkr = cleanTicker(msg.ticker || (state.panes[paneIdx] && state.panes[paneIdx].ticker) || '');
        if (!newsTkr) break;
        if (paneIdx !== -1 && state.activePane !== paneIdx) {
          state.activePane = paneIdx;
          updateActiveBorder();
        }
        window.currentTicker = newsTkr;
        var newsModal = document.getElementById('newsModal');
        if (newsModal) {
          newsModal.style.display = 'none';
          newsModal.classList.remove('visible');
        }
        if (typeof window.toggleNewsModal === 'function') {
          window.toggleNewsModal();
        }
        break;
      }
    }
  });

  /* ===================== TOPBAR SEARCH & CONTROLS ===================== */
  function closeTopSearch() {
    if (searchDropdown) searchDropdown.classList.remove('visible');
    searchSelectedIdx = -1;
  }

  function highlightMatchHtml(text, query) {
    var safe = escapeHtml(text);
    var q = String(query || '').trim();
    if (!q) return safe;
    var escRe = q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    try {
      return safe.replace(new RegExp('(' + escRe + ')', 'i'), '<mark>$1</mark>');
    } catch (e) {
      return safe;
    }
  }

  function syncSearchClearBtn() {
    if (searchWrap && searchInput) {
      searchWrap.classList.toggle('has-value', !!searchInput.value);
    }
  }

  function setSearchHighlight(nextIdx) {
    if (!searchDropdown) return;
    var items = searchDropdown.querySelectorAll('.mc-search-item');
    if (!items.length) {
      searchSelectedIdx = -1;
      return;
    }
    if (nextIdx < 0) nextIdx = items.length - 1;
    if (nextIdx >= items.length) nextIdx = 0;
    searchSelectedIdx = nextIdx;
    for (var i = 0; i < items.length; i++) {
      var active = (i === searchSelectedIdx);
      items[i].classList.toggle('is-selected', active);
      if (active && typeof items[i].scrollIntoView === 'function') {
        try { items[i].scrollIntoView({ block: 'nearest' }); } catch (e) {}
      }
    }
  }

  function renderSearchMatches(query) {
    if (!searchDropdown) return;
    var q = String(query || '').trim();
    syncSearchClearBtn();
    if (!q) {
      searchSelectedIdx = -1;
      searchDropdown.classList.remove('visible');
      searchDropdown.innerHTML = '';
      return;
    }

    var all = Array.isArray(window.ALL_STOCKS) ? window.ALL_STOCKS : [];
    var matches = [];
    if (typeof window.rankStockMatches === 'function') {
      matches = window.rankStockMatches(all, q, 15);
    } else {
      var ql = q.toLowerCase();
      for (var i = 0; i < all.length; i++) {
        var s = all[i];
        if (!s || !s.ticker) continue;
        var sym = String(s.ticker);
        var nm = String(s.name || '');
        if (sym.toLowerCase().indexOf(ql) !== -1 || nm.toLowerCase().indexOf(ql) !== -1) {
          matches.push({ ticker: cleanTicker(sym), name: nm, exchange: s.exchange || 'NSE' });
          if (matches.length >= 15) break;
        }
      }
    }

    if (!matches.length) {
      searchSelectedIdx = -1;
      searchDropdown.innerHTML = '<div style="padding:12px;text-align:center;color:#8b92a5;font-size:12px;">No matching stocks</div>';
    } else {
      var activeTkr = (state.panes[state.activePane] && cleanTicker(state.panes[state.activePane].ticker)) || '';
      var paneSlotMap = {};
      state.panes.forEach(function (p, idx) {
        var ct = cleanTicker(p.ticker);
        if (!paneSlotMap[ct]) paneSlotMap[ct] = 'P' + (idx + 1);
      });
      searchSelectedIdx = 0;
      searchDropdown.innerHTML = matches.map(function (m, idx) {
        var exch = String(m.exchange || 'NSE').toUpperCase();
        var exchCls = exch === 'INDEX' ? 'mc-exch-badge is-index' : 'mc-exch-badge';
        var openTag = '';
        if (m.ticker === activeTkr) {
          openTag = '<span class="mc-open-badge">Active</span>';
        } else if (paneSlotMap[m.ticker]) {
          openTag = '<span class="mc-open-badge">' + paneSlotMap[m.ticker] + '</span>';
        }
        return '<div class="mc-search-item' + (idx === 0 ? ' is-selected' : '') + '" data-tkr="' + escapeHtml(m.ticker) + '" data-idx="' + idx + '">' +
          '<div class="mc-search-left">' +
            '<span class="mc-search-sym">' + highlightMatchHtml(m.ticker, q) + '</span>' +
            '<span class="' + exchCls + '">' + escapeHtml(exch) + '</span>' +
            openTag +
          '</div>' +
          '<span class="mc-search-name">' + highlightMatchHtml(m.name, q) + '</span>' +
        '</div>';
      }).join('');
    }
    searchDropdown.classList.add('visible');
  }

  function commitTopSearchTicker(val) {
    if (!val) return;
    changeActivePaneTicker(val);
    if (searchInput) {
      searchInput.value = '';
      searchInput.blur();
    }
    syncSearchClearBtn();
    closeTopSearch();
  }

  if (searchInput) {
    searchInput.addEventListener('focus', function () {
      broadcastToPanes({ type: 'mc_close_menus' });
      if ((!window.ALL_STOCKS || !window.ALL_STOCKS.length) && typeof window.loadAllStocks === 'function') {
        window.loadAllStocks().then(function () { renderSearchMatches(searchInput.value); }).catch(function () {});
      }
      if (searchInput.value.trim()) {
        renderSearchMatches(searchInput.value);
      }
    });
    searchInput.addEventListener('input', function () {
      if ((!window.ALL_STOCKS || !window.ALL_STOCKS.length) && typeof window.loadAllStocks === 'function') {
        window.loadAllStocks().then(function () { renderSearchMatches(searchInput.value); }).catch(function () {});
      }
      renderSearchMatches(searchInput.value);
    });
    searchInput.addEventListener('keydown', function (e) {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        setSearchHighlight(searchSelectedIdx + 1);
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        setSearchHighlight(searchSelectedIdx - 1);
      } else if (e.key === 'Enter') {
        e.preventDefault();
        var items = searchDropdown ? searchDropdown.querySelectorAll('.mc-search-item') : [];
        var chosen = (searchSelectedIdx >= 0 && items[searchSelectedIdx]) ? items[searchSelectedIdx] : items[0];
        var val = (chosen && chosen.dataset.tkr) || searchInput.value.trim();
        commitTopSearchTicker(val);
      } else if (e.key === 'Escape') {
        closeTopSearch();
        searchInput.blur();
      }
    });
  }

  if (searchClearBtn && searchInput) {
    searchClearBtn.addEventListener('click', function (e) {
      e.stopPropagation();
      searchInput.value = '';
      syncSearchClearBtn();
      closeTopSearch();
      searchInput.focus();
    });
  }

  if (searchDropdown) {
    searchDropdown.addEventListener('mousemove', function (e) {
      var item = e.target.closest('.mc-search-item');
      if (!item) return;
      var idx = parseInt(item.getAttribute('data-idx'), 10);
      if (!isNaN(idx) && idx !== searchSelectedIdx) {
        setSearchHighlight(idx);
      }
    });
    searchDropdown.addEventListener('click', function (e) {
      var item = e.target.closest('.mc-search-item');
      if (item && item.dataset.tkr) {
        commitTopSearchTicker(item.dataset.tkr);
      }
    });
  }

  document.addEventListener('keydown', function (e) {
    if (e.key === '/' || ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k')) {
      var tag = (e.target && e.target.tagName) ? e.target.tagName.toUpperCase() : '';
      if (tag === 'INPUT' || tag === 'TEXTAREA' || (e.target && e.target.isContentEditable)) {
        if (e.key === '/') return;
      }
      if (searchInput) {
        e.preventDefault();
        searchInput.focus();
        searchInput.select();
      }
    }
  });

  document.addEventListener('click', function (e) {
    if (!e.target.closest('.modal')) {
      broadcastToPanes({ type: 'mc_close_menus' });
    }
    if (searchDropdown && !e.target.closest('#mcSearchWrap')) {
      closeTopSearch();
    }
    var newsModal = document.getElementById('newsModal');
    if (newsModal && e.target === newsModal && typeof window.toggleNewsModal === 'function') {
      window.toggleNewsModal();
    }
  });

  document.querySelectorAll('.mc-layout-btn').forEach(function (btn) {
    btn.addEventListener('click', function () {
      var layout = btn.getAttribute('data-layout');
      if (layout) setLayout(layout);
    });
  });

  var syncRangeBtn = document.getElementById('mcSyncRangeBtn');
  if (syncRangeBtn) {
    syncRangeBtn.addEventListener('click', function () {
      state.syncRange = !state.syncRange;
      updateSyncUI();
      if (state.syncRange && state.panes[state.activePane]) {
        syncAllPanesToRange(state.panes[state.activePane].range || 'ALL', state.panes[state.activePane].id);
        showToast('Timeframe sync ON (' + (state.panes[state.activePane].range || 'ALL') + ')');
      } else {
        saveState();
        showToast('Timeframe sync OFF');
      }
    });
  }

  var syncSymbolBtn = document.getElementById('mcSyncSymbolBtn');
  if (syncSymbolBtn) {
    syncSymbolBtn.addEventListener('click', function () {
      state.syncSymbol = !state.syncSymbol;
      updateSyncUI();
      if (state.syncSymbol && state.panes[state.activePane]) {
        syncAllPanesToTicker(state.panes[state.activePane].ticker, state.panes[state.activePane].id);
        showToast('Symbol sync ON (' + state.panes[state.activePane].ticker + ')');
      } else {
        saveState();
        showToast('Symbol sync OFF');
      }
    });
  }

  var syncCrosshairBtn = document.getElementById('mcSyncCrosshairBtn');
  if (syncCrosshairBtn) {
    syncCrosshairBtn.addEventListener('click', function () {
      state.syncCrosshair = !state.syncCrosshair;
      updateSyncUI();
      saveState();
      if (!state.syncCrosshair) {
        broadcastToPanes({ type: 'mc_crosshair_clear' });
        showToast('Crosshair sync OFF');
      } else {
        showToast('Crosshair sync ON');
      }
    });
  }

  function bindSplitterDrag(el, axis) {
    if (!el || !gridEl) return;
    el.addEventListener('pointerdown', function (e) {
      if (e.button !== 0) return;
      e.preventDefault();
      el.classList.add('dragging');
      gridEl.classList.add('is-dragging');

      var onMove = function (ev) {
        var rect = gridEl.getBoundingClientRect();
        if (axis === 'v' && rect.width > 0) {
          state.colRatio = Math.max(0.2, Math.min(0.8, (ev.clientX - rect.left) / rect.width));
        } else if (axis === 'h' && rect.height > 0) {
          state.rowRatio = Math.max(0.2, Math.min(0.8, (ev.clientY - rect.top) / rect.height));
        }
        updateGridTrackSizes();
      };

      var onUp = function () {
        el.classList.remove('dragging');
        gridEl.classList.remove('is-dragging');
        document.removeEventListener('pointermove', onMove);
        document.removeEventListener('pointerup', onUp);
        saveState();
      };

      document.addEventListener('pointermove', onMove);
      document.addEventListener('pointerup', onUp);
    });

    el.addEventListener('dblclick', function () {
      if (axis === 'v') state.colRatio = 0.5;
      else state.rowRatio = 0.5;
      updateGridTrackSizes();
      saveState();
    });
  }
  bindSplitterDrag(document.getElementById('mcSplitV'), 'v');
  bindSplitterDrag(document.getElementById('mcSplitH'), 'h');

  var resizeTimer = null;
  window.addEventListener('resize', function () {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(function () {
      var cap = maxChartsForDevice();
      var normalized = normalizeLayoutForDevice(state.layout);
      if (state.panes.length > cap || normalized !== state.layout) {
        setLayout(normalized);
      } else {
        updateLayoutUI();
        updateSearchTargetUI();
      }
    }, 150);
  });

  // Boot
  buildInitialState();
  renderGrid();
  if (window.DashboardWS) {
    window.DashboardWS.start(state.panes.map(function (p) { return p.ticker; }));
  }
})();
