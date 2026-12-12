// Stocks Data - loaded from backend with localStorage cache
// Cache key / version key
var _STOCKS_CACHE_KEY    = 'leverage_stocks';
var _STOCKS_VERSION_KEY  = 'leverage_stocks_version';

window.ALL_STOCKS = [];

window.addEventListener('error', function (e) {
  if (e.target.tagName === 'IMG' && e.target.src && e.target.src.includes('/logos/')) {
    e.target.style.display = 'none';
    e.preventDefault();
    e.stopPropagation();
  }
}, true);

var _stocksPromise = null;

function loadAllStocks() {
  'use strict';
  // If stocks are already populated, return immediately
  if (Array.isArray(window.ALL_STOCKS) && window.ALL_STOCKS.length > 0) {
    return Promise.resolve(window.ALL_STOCKS);
  }
  // If a request is already in-flight, return the existing promise (single in-flight request)
  if (_stocksPromise) {
    return _stocksPromise;
  }

  _stocksPromise = (async function () {
    // ── 1. Fetch the lightweight version string from server ──────────────────
    var serverVersion = null;
    try {
      var vAc = new AbortController();
      var vTo = setTimeout(function () { vAc.abort(); }, 15000);
      var vRes = await fetch('/api/stocks-version', { signal: vAc.signal });
      clearTimeout(vTo);
      if (vRes.ok) {
        var vData = await vRes.json();
        serverVersion = vData.version || null;
      }
    } catch (e) {
      // Network error – will try stale cache below
    }

    // ── 2. Check localStorage cache ──────────────────────────────────────────
    var storedVersion, storedRaw;
    try { storedVersion = localStorage.getItem(_STOCKS_VERSION_KEY); } catch(e) {}
    try { storedRaw     = localStorage.getItem(_STOCKS_CACHE_KEY); } catch(e) {}

    // Cache HIT: version matches and data exists
    if (serverVersion && serverVersion === storedVersion && storedRaw) {
      try {
        window.ALL_STOCKS = JSON.parse(storedRaw);
        window.dispatchEvent(new Event('stocksLoaded'));
        console.log('[Stocks] Cache hit – ' + window.ALL_STOCKS.length + ' stocks (localStorage)');
        return window.ALL_STOCKS;
      } catch (parseErr) {
        // Corrupt cache – fall through to re-fetch
      }
    }

    // ── 3. Version mismatch / no cache – fetch fresh from API ───────────────
    // Serve stale cache immediately as fallback, then refresh silently in background
    if (storedRaw) {
      try {
        window.ALL_STOCKS = JSON.parse(storedRaw);
        window.dispatchEvent(new Event('stocksLoaded'));
        console.log('[Stocks] Showing cached stocks while fetching fresh data...');
      } catch (e) {}
    }

    // Background retry up to 2 times
    for (var attempt = 0; attempt < 2; attempt++) {
      try {
        var ac = new AbortController();
        var to = setTimeout(function () { ac.abort(); }, 25000);
        var response = await fetch('/api/all-stocks', { signal: ac.signal });
        clearTimeout(to);
        if (!response.ok) throw new Error('HTTP ' + response.status);
        var stocks = await response.json();
        if (Array.isArray(stocks) && stocks.length > 0) {
          window.ALL_STOCKS = stocks;

          if (serverVersion) {
            try { localStorage.setItem(_STOCKS_VERSION_KEY, serverVersion); } catch(e) {}
          }
          try {
            localStorage.setItem(_STOCKS_CACHE_KEY, JSON.stringify(stocks));
          } catch (quotaErr) {}

          window.dispatchEvent(new Event('stocksLoaded'));
          console.log('[Stocks] Fetched ' + stocks.length + ' stocks from API');
          return window.ALL_STOCKS;
        }
      } catch (fetchErr) {
        if (attempt < 1) {
          await new Promise(function (r) { setTimeout(r, 3000); });
        }
      }
    }
    console.warn('[Stocks] API unavailable, using cached data');
    return window.ALL_STOCKS;
  })().finally(function () {
    _stocksPromise = null;
  });

  return _stocksPromise;
}

window.loadAllStocks = loadAllStocks;

// Shared ranked stock search used across Multi-Chart & embed ticker popovers
window.rankStockMatches = function (list, query, limit) {
  var items = Array.isArray(list) ? list : [];
  var maxOut = limit || 20;
  var rawQ = String(query || '').trim().toLowerCase();
  var cleanQ = rawQ.replace(/[^a-z0-9]/g, '');
  if (cleanQ.length > 2 && (cleanQ.endsWith('ns') || cleanQ.endsWith('bo'))) {
    cleanQ = cleanQ.slice(0, -2);
  }
  var byTicker = {};
  var scored = [];

  for (var i = 0; i < items.length; i++) {
    var s = items[i];
    if (!s || !s.ticker) continue;
    var rawSym = String(s.ticker);
    var symUpper = rawSym.trim().toUpperCase();
    var cleanSym = symUpper.replace(/\.(NS|BO)$/i, '');
    if (!cleanSym) continue;
    var symKey = cleanSym.toLowerCase().replace(/[^a-z0-9]/g, '');
    var nm = String(s.name || '');
    var rawNm = nm.toLowerCase();
    var cleanNm = rawNm.replace(/[^a-z0-9]/g, '');
    var exch = String(s.exchange || (symUpper.endsWith('.BO') ? 'BSE' : 'NSE')).toUpperCase();

    var score = 0;
    if (!cleanQ) {
      score = exch === 'INDEX' ? 120 : (exch === 'NSE' ? 100 : 80);
    } else if (symKey === cleanQ) {
      score = 1000;
    } else if (symKey.indexOf(cleanQ) === 0) {
      score = 850 - Math.min(40, symKey.length - cleanQ.length);
    } else if (cleanNm.indexOf(cleanQ) === 0) {
      score = 700;
    } else {
      var words = rawNm.split(/[\s\-_\.,]+/);
      for (var w = 0; w < words.length; w++) {
        var wk = words[w].replace(/[^a-z0-9]/g, '');
        if (wk && wk.indexOf(cleanQ) === 0) {
          score = 600;
          break;
        }
      }
      if (!score) {
        var symPos = symKey.indexOf(cleanQ);
        if (symPos !== -1) {
          score = 480 - Math.min(60, symPos * 4);
        } else {
          var nmPos = cleanNm.indexOf(cleanQ);
          if (nmPos !== -1) score = 260 - Math.min(50, nmPos * 2);
        }
      }
    }

    if (score <= 0) continue;
    if (exch === 'INDEX') score += 15;
    else if (exch === 'NSE') score += 8;

    var prev = byTicker[cleanSym];
    if (!prev || score > prev.score) {
      var entry = { ticker: cleanSym, name: nm, exchange: exch, score: score };
      byTicker[cleanSym] = entry;
      if (!prev) scored.push(entry);
      else {
        prev.name = entry.name;
        prev.exchange = entry.exchange;
        prev.score = entry.score;
      }
    }
  }

  scored.sort(function (a, b) {
    if (b.score !== a.score) return b.score - a.score;
    if (a.ticker.length !== b.ticker.length) return a.ticker.length - b.ticker.length;
    return a.ticker < b.ticker ? -1 : (a.ticker > b.ticker ? 1 : 0);
  });

  return scored.slice(0, maxOut);
};

// Bounded deferred execution: run when browser is idle, or after timeout
function _scheduleDeferredStocksLoad() {
  if (typeof window !== 'undefined' && 'requestIdleCallback' in window) {
    window.requestIdleCallback(function () {
      loadAllStocks();
    }, { timeout: 3000 });
  } else {
    setTimeout(function () {
      loadAllStocks();
    }, 1500);
  }
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', _scheduleDeferredStocksLoad);
} else {
  _scheduleDeferredStocksLoad();
}
