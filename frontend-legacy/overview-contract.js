/* overview-contract.js -- Phase 2C.2H
 *
 * Makes overview.html work for an OPTION CONTRACT the same way it works for an
 * equity ticker: live premium, day OHLC, OI and the day range.
 *
 * Why a separate file: the equity price path (/api/live-prices) deliberately
 * EXCLUDES derivative instruments (contamination guard), and the page's own
 * applyLiveStats/updateDayRange live inside an IIFE, so they cannot be reused.
 * This file therefore writes the same elements itself. It only acts when the URL
 * ticker is a contract the backend confirms; for an equity it returns immediately
 * and the page behaves exactly as before.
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

  function fmt(val) {
    if (val === null || val === undefined || isNaN(val) || val === 0) { return '--'; }
    return '\u20b9' + Number(val).toLocaleString('en-IN',
      { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  }

  function fmtPlain(val) {
    if (val === null || val === undefined || isNaN(val)) { return '--'; }
    return Number(val).toLocaleString('en-IN', { maximumFractionDigits: 2 });
  }

  function fmtVol(val) {
    if (val === null || val === undefined || isNaN(val) || val === 0) { return '--'; }
    if (val >= 10000000) { return (val / 10000000).toFixed(2) + ' Cr'; }
    if (val >= 100000) { return (val / 100000).toFixed(2) + ' L'; }
    return Number(val).toLocaleString('en-IN');
  }

  function setText(id, text) {
    var node = el(id);
    if (node) { node.textContent = text; }
  }

  function updateDayRange(low, high, current) {
    setText('statDayLow', low ? fmt(low) : '--');
    setText('statDayHigh', high ? fmt(high) : '--');
    var marker = el('statDayRangeMarker');
    if (marker && low && high && current) {
      var range = high - low;
      var pct = range > 0 ? ((current - low) / range) * 100 : 50;
      marker.style.left = Math.max(0, Math.min(100, pct)) + '%';
    }
  }

  function paint(q) {
    var ltp = q.ltp;
    var prev = q.prev_close;
    var diff = (ltp !== null && ltp !== undefined && prev) ? (ltp - prev) : null;
    var pct = (diff !== null && prev) ? (diff / prev) * 100 : null;
    var color = diff === null ? '' : (diff >= 0 ? '#089981' : '#f23645');

    var priceEl = el('headerPrice');
    if (priceEl) {
      priceEl.textContent = fmt(ltp);
      if (color) { priceEl.style.color = color; }
    }

    var chgEl = el('headerChange');
    if (chgEl) {
      if (diff === null) {
        chgEl.textContent = 'OI ' + fmtPlain(q.oi);
        chgEl.style.color = 'var(--text-secondary)';
      } else {
        var sign = diff >= 0 ? '+' : '';
        chgEl.textContent = sign + diff.toFixed(2) + ' (' + sign + pct.toFixed(2) + '%)';
        chgEl.style.color = color;
      }
    }

    // Key Statistics -- the values the page showed as "--".
    setText('statOpen', fmt(q.open));
    setText('statHigh', fmt(q.high));
    setText('statLow', fmt(q.low));
    setText('statPrevClose', fmt(prev));
    setText('statVolume', fmtVol(q.volume));
    // An option has no market capitalisation. Saying so beats the equity weight
    // table, which would print a made-up figure for a contract.
    setText('statMarketCap', '\u2014');

    updateDayRange(q.low, q.high, ltp);

    // A far-month / deep-OTM contract often has NO trade today: the provider then
    // sends open=high=low=0 and volume=0. Saying so is clearer than four dashes.
    var noTrades = (!q.open && !q.high && !q.low && !q.volume);

    var timeEl = el('liveTime');
    if (timeEl) {
      var bits = ['live'];
      if (noTrades) { bits.push('no trades today'); }
      if (q.option_type) { bits.push(q.option_type + ' ' + fmtPlain(q.strike)); }
      if (q.expiry) { bits.push(q.expiry); }
      if (q.oi !== null && q.oi !== undefined) { bits.push('OI ' + fmtPlain(q.oi)); }
      if (q.bid && q.ask) { bits.push('bid ' + fmtPlain(q.bid) + ' / ask ' + fmtPlain(q.ask)); }
      if (q.as_of) { bits.push('as of ' + q.as_of); }
      timeEl.textContent = bits.join(' \u00b7 ');
    }
  }

  function poll() {
    // Cache-buster: a live premium must never come from a cached response.
    fetch('/api/options/contract-quote?symbol=' + encodeURIComponent(ticker) +
          '&_t=' + Date.now(),
          { credentials: 'same-origin' })
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (q) {
        if (!q || q.ltp === undefined) { return; }
        try { paint(q); } catch (e) { /* never break the page */ }
      })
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
