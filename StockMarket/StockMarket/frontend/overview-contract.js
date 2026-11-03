/* overview-contract.js -- Phase 2C.2G
 *
 * Makes overview.html work for an OPTION CONTRACT the same way it works for a
 * ticker: the header shows the contract's live LTP and open interest.
 *
 * Why a separate file: the equity price path (/api/live-prices) deliberately
 * EXCLUDES derivative instruments (contamination guard C2b), so a contract would
 * otherwise keep showing "--". This file only acts when the URL ticker is a
 * contract confirmed by the backend; for an equity it returns immediately and
 * the page behaves exactly as before.
 */
(function () {
  'use strict';

  var SHAPE = /^[A-Z0-9&._-]+\d{2}[A-Z]{3}\d{2}\d+(CE|PE)$/;
  var params = new URLSearchParams(window.location.search);
  var ticker = (params.get('ticker') || '').trim().toUpperCase();
  if (!ticker || !SHAPE.test(ticker)) { return; }        // equity page: untouched

  var REFRESH_MS = 10000;
  var contract = null;

  function el(id) { return document.getElementById(id); }

  function fmt(v) {
    if (v === null || v === undefined) { return '—'; }
    return Number(v).toLocaleString('en-IN', { maximumFractionDigits: 2 });
  }

  function paint(q) {
    var priceEl = el('headerPrice');
    var changeEl = el('headerChange');
    var timeEl = el('liveTime');
    if (priceEl) { priceEl.textContent = fmt(q.ltp); priceEl.style.color = ''; }
    if (changeEl) {
      var bits = [];
      bits.push('OI ' + fmt(q.oi));
      if (q.oi_change !== null && q.oi_change !== undefined) {
        bits.push((q.oi_change >= 0 ? '+' : '') + fmt(q.oi_change));
      }
      if (q.bid !== null && q.ask !== null) {
        bits.push('bid ' + fmt(q.bid) + ' / ask ' + fmt(q.ask));
      }
      changeEl.textContent = bits.join(' · ');
      changeEl.style.color = 'var(--text-secondary)';
    }
    if (timeEl) {
      timeEl.textContent = 'live · ' + (q.option_type || '') + ' ' +
        (q.strike !== undefined ? fmt(q.strike) : '') +
        ' · ' + (q.expiry || '') + ' · as of ' + (q.as_of || '');
    }
  }

  function poll() {
    // Cache-buster: a live premium must never come from a cached response.
    fetch('/api/options/contract-quote?symbol=' + encodeURIComponent(ticker) +
          '&_t=' + Date.now(),
          { credentials: 'same-origin' })
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (q) { if (q && q.ltp !== undefined) { paint(q); } })
      .catch(function () { /* leave the page as-is; never invent a price */ });
  }

  fetch('/api/options/contract?symbol=' + encodeURIComponent(ticker),
        { credentials: 'same-origin' })
    .then(function (r) { return r.ok ? r.json() : null; })
    .then(function (c) {
      // The endpoint nests the contract: { contract: { token, symbol, ... } }.
      var cc = (c && c.contract) ? c.contract : c;
      if (!cc || !cc.token) { return; }
      contract = cc;
      var title = document.querySelector('.overview-title, h1');
      if (title && contract.symbol) { title.textContent = contract.symbol; }
      poll();
      setInterval(function () { if (!document.hidden) { poll(); } }, REFRESH_MS);
    })
    .catch(function () {});
})();
