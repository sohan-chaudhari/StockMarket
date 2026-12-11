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
  var MONTHS_LONG = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  var WEEKDAYS_LONG = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  var PICK_DAYS = ['Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa', 'Su'];                  // the picker starts on Monday (trading week)
  var TYPE_LABEL = { expiry: 'Expiry', earnings: 'Earnings', dividend: 'Dividend', ipo: 'IPO', holiday: 'Holiday' };
  var TYPE_WORD = { expiry: 'expiry', earnings: 'earnings', dividend: 'dividend', ipo: 'IPO', holiday: 'holiday' };
  var DAY_MS = 86400000, NAV_LIMIT = 12, WEEK_LIMIT = 53;                       // how far you can page from today: months in the picker, weeks with the arrows

  var calFilter = 'all';
  var calWeek = null;      // Monday (UTC-midnight ms of the IST date) of the week shown; null = the default week (this one)
  var calPicker = false;   // the date picker popover is open
  var calPickMonth = null; // { y, m } month shown inside the picker; null = the month of the shown week
  var calFocus = null;     // selector of the control to put keyboard focus on after the next render
  var alertDraft = { symbol: null, op: 'above', price: '', auto: false, query: '' };   // auto = the price is still the suggested one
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

  function pad2(n) { return (n < 10 ? '0' : '') + n; }
  function dayKey(ms) { var d = new Date(ms); return d.getUTCFullYear() + '-' + pad2(d.getUTCMonth() + 1) + '-' + pad2(d.getUTCDate()); }
  function keyMs(key) { var p = key.split('-'); return Date.UTC(+p[0], +p[1] - 1, +p[2]); }
  function todayIstMs() {                                           // today's IST date as UTC midnight: the convention every event's dayMs uses
    var c = D().clock, n = new Date((c ? c.now() : Date.now()) + 330 * 60000);
    return Date.UTC(n.getUTCFullYear(), n.getUTCMonth(), n.getUTCDate());
  }
  function mondayOf(ms) { return ms - ((new Date(ms).getUTCDay() + 6) % 7) * DAY_MS; }
  function defaultWeek(todayMs) {                                   // this week; on a weekend the trading week that is about to start
    var dow = new Date(todayMs).getUTCDay();
    return mondayOf(todayMs) + (dow === 0 || dow === 6 ? 7 * DAY_MS : 0);
  }
  function monthCells(y, m) {                                       // whole Monday-first weeks that cover the month (5 or 6 rows)
    var first = Date.UTC(y, m, 1), lead = (new Date(first).getUTCDay() + 6) % 7;
    var days = new Date(Date.UTC(y, m + 1, 0)).getUTCDate(), n = Math.ceil((lead + days) / 7) * 7, cells = [];
    for (var i = 0; i < n; i++) cells.push(first + (i - lead) * DAY_MS);
    return cells;
  }
  function rangeLabel(weekMs, year) {                               // "Dec 7 — 13", "Nov 30 — Dec 6", "Jan 4 — 10, 2027"
    var a = new Date(weekMs), b = new Date(weekMs + 6 * DAY_MS);
    var s = MONTHS[a.getUTCMonth()] + ' ' + a.getUTCDate() + ' — ' + (a.getUTCMonth() === b.getUTCMonth() ? '' : MONTHS[b.getUTCMonth()] + ' ') + b.getUTCDate();
    return b.getUTCFullYear() === year ? s : s + ', ' + b.getUTCFullYear();
  }

  /* The date picker is a popover: hide it without re-rendering, so the click that closed it still lands on whatever was under the pointer. */
  function closePicker() {
    calPicker = false;
    var body = active && active.panel === 'calendar' ? active.ctx.bodyEl : null;
    if (!body) return;
    var pop = body.querySelector('.cal-picker'); if (pop) pop.remove();
    var btn = body.querySelector('[data-cal-pick]'); if (btn) btn.setAttribute('aria-expanded', 'false');
  }
  document.addEventListener('pointerdown', function (e) {            // a click anywhere outside the picker closes it
    if (!calPicker || !e.target.closest) return;
    if (e.target.closest('.cal-picker') || e.target.closest('[data-cal-pick]')) return;
    closePicker();
  }, true);

  /* Calendar panel: a date bar (Today, calendar icon, previous / next week, the week's range), the type filter, then that
     week's events grouped by day. Only the calendar icon is shown until it is clicked: then a month picker opens under it,
     and picking any date jumps to the Mon-Sun week it belongs to. Arrow keys move between dates, Esc closes the picker. */
  function renderCalendar(ctx) {
    ctx.titleEl.textContent = 'Calendar';
    ctx.descEl.textContent = 'Expiries, results, dividends & IPOs';
    ctx.footEl.innerHTML = '';

    var todayMs = todayIstMs(), todayKey = dayKey(todayMs), td0 = new Date(todayMs);
    var curIdx = td0.getUTCFullYear() * 12 + td0.getUTCMonth();
    var defWeek = defaultWeek(todayMs);
    var week = calWeek == null ? defWeek : calWeek, weekEnd = week + 6 * DAY_MS;
    var weeksAway = Math.round((week - defWeek) / (7 * DAY_MS));
    var label = rangeLabel(week, td0.getUTCFullYear());
    var all = D().getCalendarEvents(Math.max(0, Math.round((weekEnd - todayMs) / DAY_MS)), Math.max(0, Math.round((todayMs - week) / DAY_MS)));
    var list = all.filter(function (e) { return e.dayMs >= week && e.dayMs <= weekEnd && (calFilter === 'all' || e.type === calFilter); });

    var chips = [['all', 'All'], ['expiry', 'Expiry'], ['earnings', 'Earnings'], ['dividend', 'Dividends'], ['ipo', 'IPO']]
      .map(function (c) {
        return '<button type="button" class="movers-pill' + (calFilter === c[0] ? ' is-active' : '') + '" data-cal-filter="' + c[0] + '">' + c[1] + '</button>';
      }).join('');

    /* the week's events, day by day (days before today are dimmed) */
    var rows = '';
    if (!list.length) {
      rows = '<div class="ui-empty tool-empty"><p>No ' + (calFilter === 'all' ? 'events' : TYPE_WORD[calFilter] + ' events') + ' for ' + label + '.</p></div>';
    } else {
      var lastKey = null;
      list.forEach(function (ev) {
        var past = ev.dayMs < todayMs ? ' is-past' : '';
        if (ev.key !== lastKey) {
          var dl = dayLabel(ev, todayMs);
          rows += '<div class="cal-day' + (dl.rel === 'Today' ? ' is-today' : '') + past + '"><span>' + dl.text + '</span>' + (dl.rel ? '<span class="cal-rel">' + dl.rel + '</span>' : '') + '</div>';
          lastKey = ev.key;
        }
        var link = ev.symbol && ev.symbol !== 'NIFTY' ? ' href="overview.html?ticker=' + encodeURIComponent(ev.symbol) + '"' : '';
        rows += '<' + (link ? 'a' : 'div') + ' class="cal-row' + past + '"' + link + '>' +
          '<div class="cal-main"><div class="cal-title">' + esc(ev.title) + '</div>' +
          (ev.detail ? '<div class="cal-detail">' + esc(ev.detail) + '</div>' : '') + '</div>' +
          '<span class="ui-signal cal-tag">' + TYPE_LABEL[ev.type] + '</span>' +
          '</' + (link ? 'a' : 'div') + '>';
      });
    }

    /* the month picker (only while open): the shown week is highlighted, its first and last day filled */
    var picker = '', pIdx = 0;
    if (calPicker) {
      var thu = new Date(week + 3 * DAY_MS);                          // a week belongs to the month its Thursday is in
      var pm = calPickMonth || { y: thu.getUTCFullYear(), m: thu.getUTCMonth() };
      var cells = monthCells(pm.y, pm.m), pTitle = MONTHS_LONG[pm.m] + ' ' + pm.y;
      pIdx = pm.y * 12 + pm.m;
      var focusKey = week >= cells[0] && week <= cells[cells.length - 1] ? dayKey(week) : dayKey(Date.UTC(pm.y, pm.m, 1));   // the one date Tab lands on
      var days = cells.map(function (ms) {
        var d = new Date(ms), key = dayKey(ms), dow = (d.getUTCDay() + 6) % 7, inWeek = ms >= week && ms <= weekEnd;
        var cls = 'cal-pd' + (d.getUTCMonth() !== pm.m ? ' is-out' : '') + (inWeek ? ' in-week' + (dow === 0 || dow === 6 ? ' is-edge' : '') : '') + (key === todayKey ? ' is-today' : '');
        return '<button type="button" class="' + cls + '" data-pick-day="' + key + '" tabindex="' + (key === focusKey ? 0 : -1) + '" aria-pressed="' + inWeek + '"' +
          (key === todayKey ? ' aria-current="date"' : '') + ' aria-label="' + WEEKDAYS_LONG[d.getUTCDay()] + ', ' + d.getUTCDate() + ' ' + MONTHS_LONG[d.getUTCMonth()] + ' ' + d.getUTCFullYear() + '">' + d.getUTCDate() + '</button>';
      }).join('');
      picker =
        '<div class="cal-picker" role="dialog" aria-label="Choose a date">' +
          '<div class="cal-picker-head">' +
            '<button type="button" class="cal-nav cal-nav--prev" data-cal-month="-1" aria-label="Previous month"' + (pIdx - 1 < curIdx - NAV_LIMIT ? ' disabled' : '') + '>' + IC('chevron-right', 16) + '</button>' +
            '<span class="cal-picker-title" aria-live="polite">' + pTitle + '</span>' +
            '<button type="button" class="cal-nav" data-cal-month="1" aria-label="Next month"' + (pIdx + 1 > curIdx + NAV_LIMIT ? ' disabled' : '') + '>' + IC('chevron-right', 16) + '</button>' +
          '</div>' +
          '<div class="cal-picker-wd" aria-hidden="true">' + PICK_DAYS.map(function (d) { return '<span>' + d + '</span>'; }).join('') + '</div>' +
          '<div class="cal-picker-days" role="group" aria-label="' + pTitle + '">' + days + '</div>' +
        '</div>';
    }

    ctx.bodyEl.innerHTML =
      '<div class="cal-wrap">' +
        '<div class="cal-bar">' +
          '<button type="button" class="cal-today-btn" data-cal-today' + (week === defWeek ? ' disabled' : '') + '>Today</button>' +
          '<button type="button" class="cal-pick-btn" data-cal-pick aria-label="Choose a date" aria-haspopup="dialog" aria-expanded="' + calPicker + '">' + IC('calendar', 16) + '</button>' +
          '<button type="button" class="cal-nav cal-nav--prev" data-cal-week="-1" aria-label="Previous week"' + (weeksAway - 1 < -WEEK_LIMIT ? ' disabled' : '') + '>' + IC('chevron-right', 16) + '</button>' +
          '<button type="button" class="cal-nav" data-cal-week="1" aria-label="Next week"' + (weeksAway + 1 > WEEK_LIMIT ? ' disabled' : '') + '>' + IC('chevron-right', 16) + '</button>' +
          '<span class="cal-range" aria-live="polite">' + label + '</span>' +
        '</div>' +
        picker +
        '<div class="tool-chips cal-chips" role="group" aria-label="Filter events">' + chips + '</div>' +
        '<div class="cal-list ui-scroll">' + rows + '</div>' +
      '</div>';

    var body = ctx.bodyEl;
    function redraw(focusSel) { calFocus = focusSel || null; renderCalendar(ctx); }
    function goWeek(ms) { calWeek = ms === defWeek ? null : ms; calPicker = false; calPickMonth = null; }
    body.querySelectorAll('[data-cal-filter]').forEach(function (b) {
      b.addEventListener('click', function () { calFilter = b.getAttribute('data-cal-filter'); redraw('[data-cal-filter="' + calFilter + '"]'); });
    });
    body.querySelector('[data-cal-today]').addEventListener('click', function () { goWeek(defWeek); redraw(); });
    body.querySelectorAll('[data-cal-week]').forEach(function (b) {
      b.addEventListener('click', function () {
        var dir = Number(b.getAttribute('data-cal-week'));
        goWeek(week + dir * 7 * DAY_MS);
        redraw('[data-cal-week="' + dir + '"]');
      });
    });
    body.querySelector('[data-cal-pick]').addEventListener('click', function () {
      calPicker = !calPicker; calPickMonth = null;
      redraw(calPicker ? '.cal-pd[tabindex="0"]' : '[data-cal-pick]');
    });
    body.querySelectorAll('[data-cal-month]').forEach(function (b) {
      b.addEventListener('click', function () {
        var dir = Number(b.getAttribute('data-cal-month')), i = pIdx + dir;
        calPickMonth = { y: Math.floor(i / 12), m: i % 12 };
        redraw('[data-cal-month="' + dir + '"]');
      });
    });
    body.querySelectorAll('[data-pick-day]').forEach(function (b) {
      b.addEventListener('click', function () {
        var ms = mondayOf(keyMs(b.getAttribute('data-pick-day')));
        if (Math.abs(Math.round((ms - defWeek) / (7 * DAY_MS))) > WEEK_LIMIT) return;
        goWeek(ms);
        redraw('[data-cal-pick]');
      });
    });
    body.querySelector('.cal-wrap').addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && calPicker) {                          // Esc closes the picker first; a second Esc closes the panel
        e.stopPropagation(); calPicker = false; calPickMonth = null; redraw('[data-cal-pick]'); return;
      }
      var b = e.target.closest ? e.target.closest('[data-pick-day]') : null;
      var step = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 }[e.key];
      if (!b || !step) return;
      e.preventDefault();
      var to = keyMs(b.getAttribute('data-pick-day')) + step * DAY_MS, td = new Date(to);
      var ti = td.getUTCFullYear() * 12 + td.getUTCMonth();
      if (ti < curIdx - NAV_LIMIT || ti > curIdx + NAV_LIMIT) return;
      calPickMonth = { y: td.getUTCFullYear(), m: td.getUTCMonth() };
      redraw('[data-pick-day="' + dayKey(to) + '"]');
    });
    if (calFocus) {
      var f = body.querySelector(calFocus);
      calFocus = null;
      if (f && !f.disabled) f.focus({ preventScroll: true });
    }
  }

  /* ---------- Stock search (shared by Alerts and Trade) ----------
     One search box over every listed stock (and index, where that makes sense): type a symbol or a company name, or just click
     it to see your watchlist and what is most active. Arrow keys + Enter pick, Esc closes the results (a second Esc closes the panel). */
  var openSearch = null;                                            // the search whose results are showing: { input, results }
  var panelLiveBound = false;

  function instOf(sym) {                                            // exactly this symbol, or null (never some other stock)
    var d = D(), s = String(sym || '').toUpperCase();
    var i = d.findInstrument ? d.findInstrument(s) : null;
    return i && i.symbol === s ? i : null;
  }
  function isIdx(sym) { var d = D(); return !!(d.isIndex && d.isIndex(sym)); }
  function lvl(sym, n) { return isIdx(sym) ? UI().fmtNum(n) : money(n); }   // index levels are points, stocks are rupees
  function pctText(p) { return (p >= 0 ? '+' : '') + p.toFixed(2) + '%'; }
  function isOpen(body) { return !!body && body.isConnected && !!body.closest('.ui-sheet[data-open="true"]'); }

  function searchHtml(prefix, placeholder) {
    return '<div class="stock-search" id="' + prefix + 'Search">' +
      '<div class="ui-command-input-wrap">' + IC('search', 14) +
        '<input type="text" class="ui-command-input" id="' + prefix + 'Query" placeholder="' + esc(placeholder) + '" autocomplete="off" spellcheck="false" ' +
          'role="combobox" aria-label="' + esc(placeholder) + '" aria-autocomplete="list" aria-expanded="false" aria-controls="' + prefix + 'Results" /></div>' +
      '<div class="stock-results ui-scroll" id="' + prefix + 'Results" role="listbox" hidden></div>' +
    '</div>';
  }
  function recOf(sym) {                                             // a result row for a symbol we already know (the watchlist)
    var i = instOf(sym);
    return i ? { kind: isIdx(i.symbol) ? 'Index' : 'Stock', symbol: i.symbol, name: i.name, price: i.price, pct: D().pctChange(i) } : null;
  }
  function resultRows(found) {
    var d = D();
    return found.map(function (it) {
      var up = it.pct >= 0, logo = it.kind === 'Stock' && d.mode === 'live' && d.logoHtml ? d.logoHtml(it.symbol, 24) : '';
      return '<button type="button" class="ui-command-item" role="option" data-pick="' + esc(it.symbol) + '">' +
        '<span class="ui-command-main">' + logo + '<span><strong>' + esc(it.symbol) + '</strong><small>' + esc(it.name) + '</small></span></span>' +
        '<span class="ui-mono ' + (up ? 'ui-text-green' : 'ui-text-red') + '" style="font-size:12px;">' + (it.price > 0 ? lvl(it.symbol, it.price) + ' (' + pctText(it.pct) + ')' : '—') + '</span></button>';
    }).join('');
  }
  function resultsHtml(q, kinds) {
    var d = D(), seen = {};
    function keep(r) { if (!r || kinds.indexOf(r.kind) < 0 || seen[r.symbol]) return false; seen[r.symbol] = 1; return true; }
    var groups = [];
    if (q) {
      groups.push([null, d.searchAll(q).filter(keep).slice(0, 8)]);
    } else {                                                        // nothing typed: the user's own list first, then what the market is doing
      var wl = (d.getWatchlist ? d.getWatchlist() : []).map(recOf).filter(keep).slice(0, 5);
      var all = d.searchAll('');
      var idx = all.filter(function (r) { return r.kind === 'Index'; }).filter(keep);
      var hot = all.filter(function (r) { return r.kind === 'Stock'; }).filter(keep).slice(0, 6);
      groups.push(['Your watchlist', wl], ['Indices', idx], ['Most active', hot]);
    }
    var html = groups.map(function (g) {
      return g[1].length ? (g[0] ? '<div class="ui-command-heading">' + g[0] + '</div>' : '') + resultRows(g[1]) : '';
    }).join('');
    var noun = kinds.length === 1 ? 'stock' : 'stock or index';
    return html || '<div class="ui-command-empty">' + (q ? 'No ' + noun + ' matches “' + esc(q) + '”.' : 'Type a symbol or a company name.') + '</div>';
  }
  /* o = { kinds: ['Stock'] | ['Stock','Index'], query, onQuery(q), onPick(symbol) } */
  function searchBind(body, prefix, o) {
    var input = body.querySelector('#' + prefix + 'Query'), results = body.querySelector('#' + prefix + 'Results'), hi = -1;
    if (!input || !results) return;
    input.value = o.query || '';
    function hide() {
      results.hidden = true; hi = -1; input.setAttribute('aria-expanded', 'false');
      if (openSearch && openSearch.results === results) openSearch = null;
    }
    function show() {
      if (o.onQuery) o.onQuery(input.value);
      results.innerHTML = resultsHtml(input.value.trim(), o.kinds);
      results.hidden = false; hi = -1; input.setAttribute('aria-expanded', 'true');
      openSearch = { input: input, results: results };
    }
    input.addEventListener('focus', show);
    input.addEventListener('input', show);
    input.addEventListener('keydown', function (e) {
      var rows = results.querySelectorAll('.ui-command-item');
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        if (results.hidden) { show(); rows = results.querySelectorAll('.ui-command-item'); }
        if (!rows.length) return;
        hi = e.key === 'ArrowDown' ? Math.min(hi + 1, rows.length - 1) : Math.max(hi - 1, 0);
        rows.forEach(function (r, n) { r.classList.toggle('is-selected', n === hi); });
        rows[hi].scrollIntoView({ block: 'nearest' });
      } else if (e.key === 'Enter') {
        e.preventDefault();
        var r = rows[hi >= 0 ? hi : 0];
        if (r && !results.hidden) { hide(); o.onPick(r.getAttribute('data-pick')); }
      } else if (e.key === 'Escape' && !results.hidden) {           // Esc closes the results first; a second Esc closes the panel
        e.stopPropagation(); hide();
      }
    });
    results.addEventListener('click', function (e) {
      var b = e.target.closest('[data-pick]');
      if (b) { hide(); o.onPick(b.getAttribute('data-pick')); }
    });
  }
  document.addEventListener('pointerdown', function (e) {           // a click outside the search closes its results
    if (!openSearch || !e.target.closest || e.target.closest('.stock-search')) return;
    openSearch.results.hidden = true; openSearch.input.setAttribute('aria-expanded', 'false'); openSearch = null;
  }, true);

  /* prices tick while a panel is open: update the numbers in place (a full re-render would drop what the user is typing) */
  function bindPanelLive(d) {
    if (panelLiveBound || !d.onTick) return;
    panelLiveBound = true;
    d.onTick(function () {
      if (!active) return;
      if (active.panel === 'alerts') refreshAlertsLive();
      else if (active.panel === 'trade' && tradeLive && isOpen(active.ctx.bodyEl)) tradeLive();
    });
  }


  /* ---------- Alerts ----------
     Search the whole market (the same search as the header), pick a stock or index, choose above / below and a price.
     The list is the signed-in user's own: a new account starts with none. Alerts are checked in this browser while
     LEVERAGE is open (there is no alerts service on the backend yet). */
  var QUICK_PCT = [1, 2, 5, 10];
  var alertFocus = null;         // selector of the control to put keyboard focus on after the next render
  var alertsBusy = false;        // true while this panel is changing alerts itself: the change event must not re-render a second time

  function opText(a) { return (a.op === 'above' ? 'Above ' : 'Below ') + lvl(a.symbol, a.price); }
  function alertDist(a) { var i = instOf(a.symbol); return i && i.price > 0 ? (a.price - i.price) / i.price * 100 : 999; }
  function quickPrice(i, pct) { return (i.price * (1 + (alertDraft.op === 'above' ? pct : -pct) / 100)).toFixed(2); }

  function hintFor() {                                              // the line under the price box
    var i = alertDraft.symbol ? instOf(alertDraft.symbol) : null;
    if (!i) return { text: '', bad: false };
    if (!(i.price > 0)) return { text: 'Waiting for a live price…', bad: false };
    var p = parseFloat(alertDraft.price);
    if (!isFinite(p) || p <= 0) return { text: '', bad: false };
    if (alertDraft.op === 'above' && p <= i.price) return { text: 'Enter a price above the current ' + lvl(i.symbol, i.price) + '.', bad: true };
    if (alertDraft.op === 'below' && p >= i.price) return { text: 'Enter a price below the current ' + lvl(i.symbol, i.price) + '.', bad: true };
    return { text: pctText((p - i.price) / i.price * 100) + ' from the current price', bad: false };
  }
  function paintForm(body) {                                        // hint + highlighted quick chip, without a re-render (keeps the cursor in the box)
    var h = body.querySelector('#alertHint');
    if (h) { var r = hintFor(); h.textContent = r.text; h.classList.toggle('is-bad', r.bad); }
    var i = alertDraft.symbol ? instOf(alertDraft.symbol) : null;
    body.querySelectorAll('[data-alert-pct]').forEach(function (b) {
      b.classList.toggle('is-active', !!(i && i.price > 0) && parseFloat(quickPrice(i, Number(b.getAttribute('data-alert-pct')))) === parseFloat(alertDraft.price));
    });
  }

  function refreshAlertsLive() {
    if (!active || active.panel !== 'alerts') return;
    var body = active.ctx.bodyEl, d = D();
    if (!isOpen(body)) return;
    var i = alertDraft.symbol ? instOf(alertDraft.symbol) : null;
    if (i) {
      var pct = d.pctChange(i), up = pct >= 0;
      var p = body.querySelector('[data-live-price]'); if (p) p.textContent = i.price > 0 ? lvl(i.symbol, i.price) : '—';
      var c = body.querySelector('[data-live-pct]'); if (c) { c.textContent = pctText(pct); c.className = 'ui-mono ' + (up ? 'ui-text-green' : 'ui-text-red'); }
      var box = body.querySelector('#alertPrice');
      if (box && alertDraft.auto && i.price > 0) {                  // still the suggested price: keep it in step with the live price
        alertDraft.price = (i.price * (alertDraft.op === 'above' ? 1.01 : 0.99)).toFixed(2);
        box.value = alertDraft.price;
      }
      paintForm(body);
    }
    body.querySelectorAll('[data-alert-id]').forEach(function (row) {
      var a = d.getAlerts().filter(function (x) { return x.id === row.getAttribute('data-alert-id'); })[0], ai = a && instOf(a.symbol);
      if (!ai) return;
      var now = row.querySelector('[data-live-now]'), dist = row.querySelector('[data-live-dist]');
      if (now) now.textContent = ai.price > 0 ? lvl(a.symbol, ai.price) : '—';
      if (dist) dist.textContent = ai.price > 0 ? pctText(alertDist(a)) : '—';
    });
  }

  function renderAlerts(ctx) {
    var d = D();
    ctx.titleEl.textContent = 'Price alerts';
    ctx.descEl.textContent = 'Get notified when a price crosses your level';
    ctx.footEl.innerHTML = '';
    alertsBusy = true;
    bindPanelLive(d);

    var actives = d.getAlerts().slice().sort(function (a, b) { return Math.abs(alertDist(a)) - Math.abs(alertDist(b)); });   // closest to firing first
    var hist = d.getAlertHistory();
    var cur = alertDraft.symbol ? instOf(alertDraft.symbol) : null;
    if (!cur) alertDraft.symbol = null;
    if (cur && alertDraft.price === '' && cur.price > 0) { alertDraft.price = (cur.price * (alertDraft.op === 'above' ? 1.01 : 0.99)).toFixed(2); alertDraft.auto = true; }
    var idxMode = !!(cur && isIdx(cur.symbol));

    var html = '<div class="tool-section-title">New alert</div>' + searchHtml('alert', 'Search any stock or index…');

    if (!cur) {
      html += '<p class="alert-lead">Search any NSE stock or index, pick it, then choose the price you want to be told about.</p>';
    } else {
      var up = d.pctChange(cur) >= 0;
      html +=
        '<form class="alert-form" id="alertForm" novalidate>' +
          '<div class="pt-instrument">' +
            '<div class="stock-id">' + (!idxMode && d.mode === 'live' && d.logoHtml ? d.logoHtml(cur.symbol, 28) : '') +
              '<div><strong>' + esc(cur.symbol) + '</strong><span>' + esc(cur.name) + '</span></div></div>' +
            '<div class="pt-quote"><b class="ui-mono" data-live-price>' + (cur.price > 0 ? lvl(cur.symbol, cur.price) : '—') + '</b>' +
              '<span class="ui-mono ' + (up ? 'ui-text-green' : 'ui-text-red') + '" data-live-pct>' + pctText(d.pctChange(cur)) + '</span></div>' +
            '<button type="button" class="ui-btn ui-btn--ghost ui-btn--icon-sm" data-alert-clear aria-label="Choose another stock">' + IC('x', 14) + '</button>' +
          '</div>' +
          '<div class="ui-field"><span class="ui-label">Condition</span>' +
            '<div class="ui-toggle-group alert-op" role="group" aria-label="Condition">' +
              '<button type="button" class="ui-toggle-btn' + (alertDraft.op === 'above' ? ' is-active' : '') + '" data-alert-op="above">Price above</button>' +
              '<button type="button" class="ui-toggle-btn' + (alertDraft.op === 'below' ? ' is-active' : '') + '" data-alert-op="below">Price below</button>' +
            '</div></div>' +
          '<div class="ui-field"><label class="ui-label" for="alertPrice">' + (idxMode ? 'Alert level' : 'Alert price (₹)') + '</label>' +
            '<input class="ui-input ui-mono" type="number" step="0.05" min="0" id="alertPrice" inputmode="decimal" value="' + esc(alertDraft.price) + '" />' +
            '<div class="alert-quick" role="group" aria-label="Set from the current price">' + QUICK_PCT.map(function (p) {
              return '<button type="button" class="movers-pill" data-alert-pct="' + p + '">' + (alertDraft.op === 'above' ? '+' : '−') + p + '%</button>';
            }).join('') + '</div>' +
            '<span class="alert-hint" id="alertHint" aria-live="polite"></span></div>' +
          '<p class="pnl-edit-error" id="alertError" role="alert" hidden></p>' +
          '<button type="submit" class="ui-btn ui-btn--primary alert-submit">' + IC('plus', 14) + '<span>Create alert</span></button>' +
        '</form>';
    }

    html += '<div class="tool-section-title">Active <span class="panel-count">' + actives.length + '</span></div>';
    if (!actives.length) {
      html += '<div class="ui-empty tool-empty"><p>No alerts yet. Search a stock above and set your first price level.</p></div>';
    } else {
      html += '<div class="alert-list">' + actives.map(function (a) {
        var ai = instOf(a.symbol), dist = alertDist(a);
        return '<div class="alert-row" data-alert-id="' + esc(a.id) + '"><div class="cal-main">' +
          '<div class="cal-title"><a href="overview.html?ticker=' + encodeURIComponent(a.symbol) + '">' + esc(a.symbol) + '</a> · ' + opText(a) + '</div>' +
          '<div class="cal-detail">Now <span class="num" data-live-now>' + (ai && ai.price > 0 ? lvl(a.symbol, ai.price) : '—') + '</span> · ' +
            '<span class="num" data-live-dist>' + (dist === 999 ? '—' : pctText(dist)) + '</span> away · ' + esc(d.fmtStamp(a.createdTs, a.createdAt)) + '</div></div>' +
          '<button type="button" class="ui-btn ui-btn--ghost ui-btn--icon-sm" data-alert-del="' + esc(a.id) + '" aria-label="Delete alert for ' + esc(a.symbol) + '">' + IC('trash-2', 14) + '</button></div>';
      }).join('') + '</div>';
    }

    if (hist.length) {
      html += '<div class="tool-section-title">Triggered <span class="panel-count">' + hist.length + '</span>' +
        '<button type="button" class="alert-link" data-alert-clear-history>Clear</button></div>' +
        '<div class="alert-list">' + hist.slice(0, 8).map(function (h) {
          return '<div class="alert-row is-done"><div class="cal-main">' +
            '<div class="cal-title">' + esc(h.symbol) + ' crossed ' + (h.op === 'above' ? 'above ' : 'below ') + lvl(h.symbol, h.price) + '</div>' +
            '<div class="cal-detail">Hit <span class="num">' + lvl(h.symbol, h.hit) + '</span> · ' + esc(d.fmtStamp(h.triggeredTs, h.triggeredAt)) + '</div></div></div>';
        }).join('') + '</div>';
    }
    ctx.bodyEl.innerHTML = html;

    var body = ctx.bodyEl;
    function again(focusSel) { alertFocus = focusSel || null; renderAlerts(ctx); }
    searchBind(body, 'alert', {
      kinds: ['Stock', 'Index'], query: alertDraft.query,
      onQuery: function (q) { alertDraft.query = q; },
      onPick: function (sym) {
        alertDraft.symbol = String(sym).toUpperCase(); alertDraft.price = ''; alertDraft.auto = false; alertDraft.query = '';
        if (d.setWatch) d.setWatch('alert-draft', [alertDraft.symbol]);                                  // live price for whatever was searched
        if (d.ensureInstruments) d.ensureInstruments([alertDraft.symbol]).then(refreshAlertsLive);
        again('#alertPrice');
      }
    });

    /* the form */
    var form = body.querySelector('#alertForm');
    if (form) {
      var err = body.querySelector('#alertError'), box = body.querySelector('#alertPrice');
      paintForm(body);
      body.querySelector('[data-alert-clear]').addEventListener('click', function () { alertDraft.symbol = null; alertDraft.price = ''; alertDraft.auto = false; again('#alertQuery'); });
      body.querySelectorAll('[data-alert-op]').forEach(function (b) {
        b.addEventListener('click', function () { alertDraft.op = b.getAttribute('data-alert-op'); alertDraft.price = ''; alertDraft.auto = false; again('[data-alert-op="' + alertDraft.op + '"]'); });
      });
      body.querySelectorAll('[data-alert-pct]').forEach(function (b) {
        b.addEventListener('click', function () {
          var i = instOf(alertDraft.symbol); if (!i || !(i.price > 0)) return;
          alertDraft.price = quickPrice(i, Number(b.getAttribute('data-alert-pct'))); alertDraft.auto = false;
          box.value = alertDraft.price; err.hidden = true; paintForm(body);
        });
      });
      box.addEventListener('input', function (e) { alertDraft.price = e.target.value; alertDraft.auto = false; err.hidden = true; paintForm(body); });
      form.addEventListener('submit', function (e) {
        e.preventDefault();
        alertsBusy = true;
        var res = d.addAlert(alertDraft.symbol, alertDraft.op, box.value);
        if (!res.ok) { alertsBusy = false; err.textContent = res.error; err.hidden = false; return; }
        UI().toast('Alert created', res.alert.symbol + ' ' + (res.alert.op === 'above' ? 'above ' : 'below ') + lvl(res.alert.symbol, res.alert.price), 'success');
        alertDraft.price = ''; alertDraft.auto = false;
        again();
      });
    }

    body.querySelectorAll('[data-alert-del]').forEach(function (b) {
      b.addEventListener('click', function () { alertsBusy = true; d.removeAlert(b.getAttribute('data-alert-del')); again(); });
    });
    var clr = body.querySelector('[data-alert-clear-history]');
    if (clr) clr.addEventListener('click', function () { alertsBusy = true; d.clearAlertHistory(); again(); });

    alertsBusy = false;
    if (alertFocus) {
      var f = body.querySelector(alertFocus);
      alertFocus = null;
      if (f && !f.disabled) f.focus({ preventScroll: true });
    }
  }

  // The alert list changed outside this panel (an alert fired, another tab / sign-in): redraw, keeping what the user typed.
  global.addEventListener('leverage:alerts', function () {
    if (alertsBusy || !active || active.panel !== 'alerts') return;
    var body = active.ctx.bodyEl;
    if (!isOpen(body)) return;
    var fid = document.activeElement && body.contains(document.activeElement) ? document.activeElement.id : '';
    renderAlerts(active.ctx);
    if (fid) { var el = body.querySelector('#' + fid); if (el) el.focus({ preventScroll: true }); }
  });


  /* ---------- Paper Trade (shared by Dashboard, Overview, Chart) ----------
     ctx.trade = { symbol, searchable, onSymbol }. searchable = true only where no stock is in context (Dashboard): the panel
     opens with just the search box - nothing is pre-picked - and any listed stock can be traded. On a stock's own Overview /
     Chart page that stock is fixed. */
  var T = { side: 'BUY', type: 'MARKET', qty: '1', limit: '', sl: '', tp: '', lastKey: '', query: '' };
  var QTY_PRESETS = [1, 5, 10, 50, 100], SL_PRESETS = [1, 2, 5], TP_PRESETS = [2, 5, 10], LIMIT_PRESETS = [1, 2, 5];
  var tradeLive = null;          // refreshes the open Trade panel's numbers in place (set by renderTrade)
  var tradeKeep = null;          // copies what the user typed into T (set by renderTrade), so a re-render never loses it
  var tradeLimitOk = null;       // whether the Limit button was offered by the last render (the server may only confirm it later)

  /* ---- Pending limit orders (live mode): the signed-in user's resting orders, with Cancel ---------------------------------
     They are kept by the server (funds reserved, filled by the engine when the price is reached - even with every tab closed -
     and expired at 15:30 IST), so this list is only a view of D.getPendingOrders(). */
  function pendDist(o) {                                            // how far the price still has to travel to the limit, in % of the current price
    var i = instOf(o.symbol);
    return i && i.price > 0 ? (o.limit - i.price) / i.price * 100 : null;
  }
  function pendingHtml(d) {
    var list = d.getPendingOrders ? d.getPendingOrders() : [];
    if (!list.length) return '';
    var info = d.getPendingInfo ? d.getPendingInfo() : { reserved: 0 };
    return '<div class="tool-section-title">Pending orders <span class="panel-count">' + list.length + '</span>' +
        '<span class="pt-reserved">' + money(info.reserved) + ' reserved</span></div>' +
      '<div class="pt-pending">' + list.map(function (o) {
        var buy = o.side === 'LONG', i = instOf(o.symbol), dist = pendDist(o);
        return '<div class="alert-row pt-pend" data-pend-id="' + esc(o.id) + '"><div class="cal-main">' +
          '<div class="cal-title"><b>' + esc(o.symbol) + '</b> · <span class="' + (buy ? 'ui-text-green' : 'ui-text-red') + '">' + (buy ? 'Buy' : 'Sell') + '</span> <span class="num">' + esc(o.qty) + '</span> @ ' +
            '<span class="num">' + money(o.limit) + '</span> <span class="pt-pend-kind">Limit</span></div>' +
          '<div class="cal-detail">Now <span class="num" data-pend-now>' + (i && i.price > 0 ? money(i.price) : '—') + '</span> · ' +
            '<span class="num" data-pend-dist>' + (dist == null ? '—' : pctText(dist)) + '</span> to go · <span class="num">' + money(o.reserved) + '</span> reserved</div></div>' +
          '<button type="button" class="ui-btn ui-btn--ghost ui-btn--sm" data-pend-cancel="' + esc(o.id) + '" aria-label="Cancel the limit order for ' + esc(o.symbol) + '">Cancel</button></div>';
      }).join('') + '</div>';
  }
  function paintPendingLive(body) {                                 // prices ticked: refresh "Now" and "to go" without rebuilding the rows
    var d = D(), list = d.getPendingOrders ? d.getPendingOrders() : [];
    body.querySelectorAll('[data-pend-id]').forEach(function (row) {
      var o = list.filter(function (x) { return x.id === row.getAttribute('data-pend-id'); })[0], i = o && instOf(o.symbol), dist = o && pendDist(o);
      var now = row.querySelector('[data-pend-now]'), dd = row.querySelector('[data-pend-dist]');
      if (now) now.textContent = i && i.price > 0 ? money(i.price) : '—';
      if (dd) dd.textContent = dist == null ? '—' : pctText(dist);
    });
  }
  function paintPending(ctx) {                                      // (re)draw the list inside the open Trade panel and wire its Cancel buttons
    var d = D(), ui = UI(), wrap = ctx.bodyEl.querySelector('#ptPendingWrap');
    if (!wrap) return;
    wrap.innerHTML = pendingHtml(d);
    wrap.querySelectorAll('[data-pend-cancel]').forEach(function (b) {
      b.addEventListener('click', function () {
        if (b.disabled) return;
        b.disabled = true;                                          // one click = one cancel
        d.orders.cancel(b.getAttribute('data-pend-cancel')).then(function (res) {
          if (res.ok) ui.toast('Limit order cancelled', money(res.refunded) + ' returned to your balance', 'success');
          else if (res.gone) ui.toast('Order no longer pending', res.error, 'info');
          else { ui.toast('Could not cancel the order', res.error, 'error'); b.disabled = false; }
          if (ui.updateAuthHeaderUI) ui.updateAuthHeaderUI();       // the balance changed
        });
      });
    });
  }
  // The pending list changed outside this panel (a fill, an expiry, another tab, the server confirmed it handles limit orders):
  // redraw the list in place; only when the Limit button itself has to appear / go away, re-render the whole panel (keeping the draft).
  global.addEventListener('leverage:orders', function () {
    if (!active || active.panel !== 'trade' || !isOpen(active.ctx.bodyEl)) return;
    var d = D(), body = active.ctx.bodyEl, live = d.mode === 'live';
    var limitOk = !live || !!(d.limitOrdersSupported && d.limitOrdersSupported());
    if (tradeLimitOk !== null && limitOk !== tradeLimitOk) {
      var fid = document.activeElement && body.contains(document.activeElement) ? document.activeElement.id : '';
      if (tradeKeep) tradeKeep();
      renderTrade(active.ctx);
      if (fid) { var el = body.querySelector('#' + fid); if (el) el.focus({ preventScroll: true }); }
      return;
    }
    paintPending(active.ctx);
    if (tradeLive) tradeLive();
  });

  function renderTrade(ctx) {
    var d = D(), ui = UI(), cfg = ctx.trade || {}, body = ctx.bodyEl, live = d.mode === 'live';
    var inst = cfg.symbol ? instOf(cfg.symbol) : null;
    if (!inst) cfg.symbol = null;
    bindPanelLive(d);
    tradeLive = null; tradeKeep = null;
    // Live: offer Limit only once the server has confirmed it handles limit orders (a server that does not would
    // ignore the order type and fill at market). The demo engine always supports it.
    var limitOk = !live || !!(d.limitOrdersSupported && d.limitOrdersSupported());
    if (T.type === 'LIMIT' && !limitOk) T.type = 'MARKET';
    tradeLimitOk = limitOk;
    ctx.titleEl.textContent = 'Paper Trade';
    ctx.descEl.textContent = 'Practice with virtual money';

    function pickStock(sym) {
      T.query = ''; cfg.symbol = String(sym).toUpperCase(); T.lastKey = '';
      if (cfg.onSymbol) cfg.onSymbol(cfg.symbol);
      if (d.setWatch) d.setWatch('trade', [cfg.symbol]);                                               // live price for whatever was searched
      if (d.ensureInstruments) d.ensureInstruments([cfg.symbol]).then(function () { if (tradeLive) tradeLive(); });
      renderTrade(ctx);
      var q = body.querySelector('#ptQty'); if (q) q.focus({ preventScroll: true });
    }
    function bindSearch() {
      searchBind(body, 'pt', { kinds: ['Stock'], query: T.query, onQuery: function (q) { T.query = q; }, onPick: pickStock });
    }

    var head = cfg.searchable ? searchHtml('pt', 'Search any stock to trade…') : '';
    if (!inst) {                                                    // Dashboard, nothing picked yet: just the search
      body.innerHTML = head + '<p class="alert-lead">Search any NSE stock, pick it, then set the quantity, stop loss and target.</p><div id="ptPendingWrap"></div>';
      ctx.footEl.innerHTML = '<p class="pt-note">Paper trading uses virtual money. No real orders are placed.</p>';
      bindSearch();
      paintPending(ctx);                                            // pending limit orders are listed even before a stock is picked
      tradeLive = function () { paintPendingLive(body); };
      return;
    }

    var buy = T.side === 'BUY', priceOk = inst.price > 0;
    var key = inst.symbol + '|' + T.side;
    if (T.lastKey !== key) {            // new stock or side: restart SL / target from sensible defaults (-3% / +5%; reversed for a sell)
      T.sl = priceOk ? (inst.price * (buy ? 0.97 : 1.03)).toFixed(2) : '';
      T.tp = priceOk ? (inst.price * (buy ? 1.05 : 0.95)).toFixed(2) : '';
      // limit price: live waits for a better price (1% under for a buy, over for a sell: a limit at the current price fills at once); the demo engine fills at the limit
      T.limit = priceOk ? (inst.price * (live ? (buy ? 0.99 : 1.01) : 1)).toFixed(2) : '';
      T.slAuto = T.tpAuto = true;                                   // still the suggested levels: a live limit price that moves takes them along (until the user edits them)
      T.lastKey = priceOk ? key : '';                               // no price yet: the defaults are filled in when it arrives
    }
    var pct = d.pctChange(inst), up = pct >= 0;
    var closed = live && d.getMarketStatus && !d.getMarketStatus().open;
    var held = (d.getPositions ? d.getPositions() : []).filter(function (p) { return p.symbol === inst.symbol; });

    body.innerHTML = head +
      '<div class="pt-instrument">' +
        '<div class="stock-id">' + (live && d.logoHtml && !isIdx(inst.symbol) ? d.logoHtml(inst.symbol, 28) : '') +
          '<div><strong>' + esc(inst.symbol) + '</strong><span>' + esc(inst.name) + '</span></div></div>' +
        '<div class="pt-quote"><b class="ui-mono" data-live-price>' + (priceOk ? money(inst.price) : '—') + '</b>' +
          '<span class="ui-mono ' + (up ? 'ui-text-green' : 'ui-text-red') + '" data-live-pct>' + pctText(pct) + '</span></div>' +
        (cfg.searchable ? '<button type="button" class="ui-btn ui-btn--ghost ui-btn--icon-sm" data-pt-clear aria-label="Choose another stock">' + IC('x', 14) + '</button>' : '') +
      '</div>' +
      (closed ? '<div class="ui-alert pt-notice"><span class="ui-alert-icon">' + IC('info', 15) + '</span><div><div class="ui-alert-title">Market closed</div>' +
        '<div class="ui-alert-desc">Paper orders can be placed 09:15–15:30 IST on trading days.</div></div></div>' : '') +
      (held.length ? '<div class="pt-held">You hold ' + held.map(function (p) {
        var pnl = d.getPositionPnl(p).pnl;
        return '<b>' + (p.side === 'LONG' ? 'Long ' : 'Short ') + p.qty + '</b> <span class="ui-mono ' + (pnl >= 0 ? 'ui-text-green' : 'ui-text-red') + '">(' + (pnl >= 0 ? '+' : '−') + money(Math.abs(pnl)) + ')</span>';
      }).join(' · ') + '</div>' : '') +
      '<div class="ui-segment ui-segment--side" role="group" aria-label="Side">' +
        '<button type="button" class="ui-segment-btn' + (buy ? ' is-buy' : '') + '" data-pt-side="BUY" aria-pressed="' + buy + '">Buy</button>' +
        '<button type="button" class="ui-segment-btn' + (!buy ? ' is-sell' : '') + '" data-pt-side="SELL" aria-pressed="' + (!buy) + '">Sell</button>' +
      '</div>' +
      '<div class="ui-segment" role="group" aria-label="Order type">' +
        '<button type="button" class="ui-segment-btn' + (T.type === 'MARKET' ? ' is-on' : '') + '" data-pt-type="MARKET">Market</button>' +
        (limitOk ? '<button type="button" class="ui-segment-btn' + (T.type === 'LIMIT' ? ' is-on' : '') + '" data-pt-type="LIMIT">Limit</button>' : '') +
      '</div>' +
      '<div class="pt-grid">' +
        '<div class="ui-field"><label class="ui-label" for="ptQty">Quantity</label><input class="ui-input ui-mono" type="number" id="ptQty" min="1" step="1" value="' + esc(T.qty) + '" /></div>' +
        (T.type === 'LIMIT'
          ? '<div class="ui-field"><label class="ui-label" for="ptLimit">Limit price</label><input class="ui-input ui-mono" type="number" id="ptLimit" step="0.05" min="0" value="' + esc(T.limit || (priceOk ? inst.price.toFixed(2) : '')) + '" />' +
              (live ? '<div class="pt-quick">' + LIMIT_PRESETS.map(function (n) { return '<button type="button" class="movers-pill" data-pt-lim="' + n + '">' + (buy ? '−' : '+') + n + '%</button>'; }).join('') + '</div>' : '') + '</div>'
          : '<div class="ui-field"><label class="ui-label">Price</label><input class="ui-input ui-mono" value="Market" disabled /></div>') +
      '</div>' +
      (live && T.type === 'LIMIT' ? '<span class="pt-hint pt-limit-hint" id="ptLimitHint"></span>' : '') +
      '<div class="pt-quick" role="group" aria-label="Quantity presets">' + QTY_PRESETS.map(function (n) {
        return '<button type="button" class="movers-pill" data-pt-qty="' + n + '">' + n + '</button>';
      }).join('') + '<button type="button" class="movers-pill" data-pt-qty="max" aria-label="Largest quantity your balance can buy">Max</button></div>' +
      '<span class="pt-hint" id="ptQtyHint" style="margin-top:-4px;"></span>' +
      '<div class="pt-cmp"><span>Current price</span><b class="ui-mono" data-live-cmp>' + (priceOk ? money(inst.price) : '—') + '</b></div>' +
      '<div class="pt-grid">' +
        '<div class="ui-field"><label class="ui-label" for="ptSl">Stop loss</label><input class="ui-input ui-mono" type="number" id="ptSl" step="0.05" value="' + esc(T.sl) + '" />' +
          '<div class="pt-quick">' + SL_PRESETS.map(function (n) { return '<button type="button" class="movers-pill" data-pt-sl="' + n + '">' + (buy ? '−' : '+') + n + '%</button>'; }).join('') + '</div>' +
          '<span class="pt-hint" id="ptSlHint"></span></div>' +
        '<div class="ui-field"><label class="ui-label" for="ptTp">Target (TP)</label><input class="ui-input ui-mono" type="number" id="ptTp" step="0.05" value="' + esc(T.tp) + '" />' +
          '<div class="pt-quick">' + TP_PRESETS.map(function (n) { return '<button type="button" class="movers-pill" data-pt-tp="' + n + '">' + (buy ? '+' : '−') + n + '%</button>'; }).join('') + '</div>' +
          '<span class="pt-hint" id="ptTpHint"></span></div>' +
      '</div>' +
      '<dl class="pt-summary" id="ptSummary"></dl>' +
      '<p class="pt-error" id="ptError" role="alert" hidden></p>' +
      '<div id="ptPendingWrap"></div>';

    ctx.footEl.innerHTML =
      '<button type="button" class="ui-btn ' + (buy ? 'ui-btn--buy' : 'ui-btn--sell') + '" id="ptSubmit" style="width:100%;"' + (priceOk ? '' : ' disabled') + '>' + (buy ? 'Buy ' : 'Sell ') + esc(inst.symbol) + (live && T.type === 'LIMIT' ? ' at limit' : '') + '</button>' +
      (live && T.type === 'LIMIT' ? '<p class="pt-note">Day order: if it has not filled by 15:30 IST it expires and the reserved amount returns to your balance.</p>' : '') +
      '<p class="pt-note">Paper trading uses virtual money. No real orders are placed.</p>';
    paintPending(ctx);

    function el(id) { return document.getElementById(id); }
    function num(id) { var e = el(id); return e ? parseFloat(e.value) : NaN; }
    /* Live: a limit the market has not reached yet WAITS (its funds are reserved; the server fills it when the price gets there);
       one the market is already at or past fills at once, at the market price. The price the position will ENTER at drives the
       stop / target checks and the cost, exactly as the server does. The demo engine fills a limit order at its limit price. */
    function limitPx() { return T.type === 'LIMIT' ? num('ptLimit') : NaN; }
    function resting() {
      var lp = limitPx(), i = instOf(inst.symbol) || inst;
      if (!live || !(lp > 0)) return false;
      return !(i.price > 0) || (buy ? lp < i.price : lp > i.price);
    }
    function entryPrice() { var i = instOf(inst.symbol) || inst, lp = limitPx(); return lp > 0 && (!live || resting()) ? lp : i.price; }
    function maxQty() { var px = entryPrice(), bal = d.getBalance(); return px > 0 && bal > 0 ? Math.floor(bal / px) : 0; }   // the order is paid for in full

    function summary() {
      var qty = Math.max(0, Math.floor(num('ptQty')) || 0), px = entryPrice();
      var sl = num('ptSl'), tp = num('ptTp');
      var value = qty * px, margin = live ? value : value * 0.2, bal = d.getBalance(), signed = d.getUser().loggedIn;
      var risk = isFinite(sl) ? Math.abs(px - sl) * qty : NaN;
      var reward = isFinite(tp) ? Math.abs(tp - px) * qty : NaN;
      var rr = risk > 0 && reward >= 0 ? (reward / risk).toFixed(2) : '--';
      function hint(id, lvlv) { var e = el(id); if (e) e.textContent = isFinite(lvlv) && px ? ((lvlv - px) / px * 100 >= 0 ? '+' : '') + ((lvlv - px) / px * 100).toFixed(2) + '% from entry' : ''; }
      hint('ptSlHint', sl); hint('ptTpHint', tp);
      var qh = el('ptQtyHint'), mq = maxQty();                      // what the balance allows
      if (qh) {
        var over = signed && px > 0 && value > bal;
        qh.textContent = over ? 'This order (' + money(value) + ') is more than your balance.' : (signed && mq > 0 ? 'Your balance covers up to ' + mq + ' shares.' : '');
        qh.style.color = over ? 'var(--market-red)' : '';
      }
      body.querySelectorAll('[data-pt-qty]').forEach(function (b) {
        var v = b.getAttribute('data-pt-qty') === 'max' ? mq : Number(b.getAttribute('data-pt-qty'));
        b.classList.toggle('is-active', v > 0 && qty === v);
      });
      body.querySelectorAll('[data-pt-sl]').forEach(function (b) {
        var n = Number(b.getAttribute('data-pt-sl')); b.classList.toggle('is-active', px > 0 && isFinite(sl) && Math.abs(sl - px * (buy ? 1 - n / 100 : 1 + n / 100)) < 0.005);
      });
      body.querySelectorAll('[data-pt-tp]').forEach(function (b) {
        var n = Number(b.getAttribute('data-pt-tp')); b.classList.toggle('is-active', px > 0 && isFinite(tp) && Math.abs(tp - px * (buy ? 1 + n / 100 : 1 - n / 100)) < 0.005);
      });
      var now = (instOf(inst.symbol) || inst).price, lp = limitPx(), waits = resting();
      body.querySelectorAll('[data-pt-lim]').forEach(function (b) {
        var n = Number(b.getAttribute('data-pt-lim')); b.classList.toggle('is-active', now > 0 && lp > 0 && Math.abs(lp - now * (buy ? 1 - n / 100 : 1 + n / 100)) < 0.005);
      });
      var lh = el('ptLimitHint');                                    // live Limit: what this price will do
      if (lh) {
        lh.textContent = !(now > 0) ? 'Waiting for a live price…'
          : !(lp > 0) ? (buy ? 'A buy limit waits for the price to fall to it: set it at or below the current price (' + money(now) + ').'
                             : 'A sell limit waits for the price to rise to it: set it at or above the current price (' + money(now) + ').')
          : waits ? (buy ? 'Waits for the price to fall to ' : 'Waits for the price to rise to ') + money(lp) + ' (' + pctText((lp - now) / now * 100) + ' from now), then ' + (buy ? 'buys' : 'sells') + ' at the market price.'
          : 'At or ' + (buy ? 'above' : 'below') + ' the current price (' + money(now) + '): this fills right away at the market price. For it to wait, set it ' + (buy ? 'below' : 'above') + ' the current price.';
      }
      function row(k, v, cls) { return '<div><dt>' + k + '</dt><dd class="ui-mono ' + (cls || '') + '">' + v + '</dd></div>'; }
      el('ptSummary').innerHTML =
        row('Order value', money(value)) +
        row(live ? (waits ? 'Reserved until it fills' : 'Cost (full order value)') : 'Margin required (5x)', money(margin)) +
        row('Available balance', money(bal)) +
        row('Max risk', isFinite(risk) ? money(risk) : '--', 'ui-text-red') +
        row('Max reward', isFinite(reward) ? money(reward) : '--', 'ui-text-green') +
        row('Risk : Reward', rr === '--' ? '--' : '1 : ' + rr);
    }
    summary();

    /* prices tick: refresh the quote and the numbers that depend on it, never the boxes the user is typing in */
    tradeLive = function () {
      var i = instOf(inst.symbol); if (!i) return;
      if (!priceOk && i.price > 0) { renderTrade(ctx); return; }    // the first price arrived: build the SL / target defaults and enable the button
      var pc = d.pctChange(i), u = pc >= 0;
      var p = body.querySelector('[data-live-price]'); if (p) p.textContent = i.price > 0 ? money(i.price) : '—';
      var cm = body.querySelector('[data-live-cmp]'); if (cm) cm.textContent = i.price > 0 ? money(i.price) : '—';
      var c = body.querySelector('[data-live-pct]'); if (c) { c.textContent = pctText(pc); c.className = 'ui-mono ' + (u ? 'ui-text-green' : 'ui-text-red'); }
      summary();
      paintPendingLive(body);
    };

    function keep() { T.qty = el('ptQty').value; var l = el('ptLimit'); if (l) T.limit = l.value; T.sl = el('ptSl').value; T.tp = el('ptTp').value; }
    tradeKeep = keep;
    /* The price the position will enter at moved with the limit price: a stop loss / target that are still the suggested ones follow it
       (otherwise "-5%" on the limit leaves a stop above the new entry). Once the user edits or picks one, it stays theirs. */
    function rebase() {
      if (!(live && T.type === 'LIMIT')) return;
      var px = entryPrice(); if (!(px > 0)) return;
      if (T.slAuto) el('ptSl').value = (px * (buy ? 0.97 : 1.03)).toFixed(2);
      if (T.tpAuto) el('ptTp').value = (px * (buy ? 1.05 : 0.95)).toFixed(2);
    }
    ['ptQty', 'ptLimit', 'ptSl', 'ptTp'].forEach(function (id) {
      var e = el(id);
      if (e) e.addEventListener('input', function () {
        if (id === 'ptSl') T.slAuto = false; else if (id === 'ptTp') T.tpAuto = false; else if (id === 'ptLimit') rebase();
        keep(); summary(); el('ptError').hidden = true;
      });
    });
    body.querySelectorAll('[data-pt-side]').forEach(function (b) { b.addEventListener('click', function () { keep(); T.side = b.getAttribute('data-pt-side'); renderTrade(ctx); }); });
    body.querySelectorAll('[data-pt-type]').forEach(function (b) { b.addEventListener('click', function () { keep(); T.type = b.getAttribute('data-pt-type'); renderTrade(ctx); }); });
    body.querySelectorAll('[data-pt-qty]').forEach(function (b) {
      b.addEventListener('click', function () {
        var v = b.getAttribute('data-pt-qty') === 'max' ? maxQty() : Number(b.getAttribute('data-pt-qty'));
        if (!(v >= 1)) { el('ptError').textContent = d.getUser().loggedIn ? 'Your balance does not cover even one share.' : 'Sign in to trade with your virtual balance.'; el('ptError').hidden = false; return; }
        el('ptQty').value = v; keep(); summary(); el('ptError').hidden = true;
      });
    });
    body.querySelectorAll('[data-pt-lim]').forEach(function (b) {      // limit price: n% under the current price for a buy, over it for a sell
      b.addEventListener('click', function () {
        var now = (instOf(inst.symbol) || inst).price; if (!(now > 0)) return; var n = Number(b.getAttribute('data-pt-lim'));
        el('ptLimit').value = (now * (buy ? 1 - n / 100 : 1 + n / 100)).toFixed(2); rebase(); keep(); summary(); el('ptError').hidden = true;
      });
    });
    body.querySelectorAll('[data-pt-sl]').forEach(function (b) {
      b.addEventListener('click', function () {
        var px = entryPrice(); if (!(px > 0)) return; var n = Number(b.getAttribute('data-pt-sl'));
        T.slAuto = false;
        el('ptSl').value = (px * (buy ? 1 - n / 100 : 1 + n / 100)).toFixed(2); keep(); summary(); el('ptError').hidden = true;
      });
    });
    body.querySelectorAll('[data-pt-tp]').forEach(function (b) {
      b.addEventListener('click', function () {
        var px = entryPrice(); if (!(px > 0)) return; var n = Number(b.getAttribute('data-pt-tp'));
        T.tpAuto = false;
        el('ptTp').value = (px * (buy ? 1 + n / 100 : 1 - n / 100)).toFixed(2); keep(); summary(); el('ptError').hidden = true;
      });
    });

    if (cfg.searchable) {
      bindSearch();
      body.querySelector('[data-pt-clear]').addEventListener('click', function () {
        keep(); cfg.symbol = null; if (cfg.onSymbol) cfg.onSymbol(null);
        renderTrade(ctx); var q = body.querySelector('#ptQuery'); if (q) q.focus({ preventScroll: true });
      });
    }

    el('ptSubmit').addEventListener('click', function () {
      keep();
      var err = el('ptError');
      var qty = Math.floor(parseFloat(T.qty)), px = entryPrice(), sl = parseFloat(T.sl), tp = parseFloat(T.tp), msg = '';
      if (!(qty >= 1)) msg = 'Enter a quantity of at least 1.';
      else if (T.type === 'LIMIT' && !(parseFloat(T.limit) > 0)) msg = 'Enter a limit price.';
      else if (isFinite(sl) && (buy ? sl >= px : sl <= px)) msg = buy ? 'Stop loss must be below the entry price for a buy.' : 'Stop loss must be above the entry price for a sell.';
      else if (isFinite(tp) && (buy ? tp <= px : tp >= px)) msg = buy ? 'Target must be above the entry price for a buy.' : 'Target must be below the entry price for a sell.';
      if (msg) { err.textContent = msg; err.hidden = false; return; }
      var submit = el('ptSubmit');
      if (submit.disabled) return;                                       // one click = one order
      if (live && !d.getUser().loggedIn) { ui.openDialog('authDialogBackdrop'); return; }
      if (d.getUser().loggedIn && qty * px > d.getBalance()) { err.textContent = 'Not enough balance: this order needs ' + money(qty * px) + ' and you have ' + money(d.getBalance()) + '.'; err.hidden = false; return; }
      if (live && !d.getMarketStatus().open) { err.textContent = 'The market is closed. Paper trades can be placed between 09:15 and 15:30 IST on trading days.'; err.hidden = false; return; }
      submit.disabled = true;
      d.orders.place({ symbol: inst.symbol, side: T.side, qty: qty, sl: isFinite(sl) ? sl : '', tp: isFinite(tp) ? tp : '', limit: T.type === 'LIMIT' ? T.limit : '', type: T.type }).then(function (res) {
        submit.disabled = false;
        if (!res.ok) {
          if (res.needsLogin) { ui.openDialog('authDialogBackdrop'); return; }
          err.textContent = res.error; err.hidden = false; return;
        }
        ui.updateAuthHeaderUI();
        if (res.pending) {                                                // a limit order waiting for its price: funds reserved, listed under "Pending orders"
          ui.toast(res.duplicate ? 'Order already placed' : 'Limit order placed', (buy ? 'Buy ' : 'Sell ') + res.qty + ' ' + res.symbol + ' @ ' + money(res.limit) +
            (res.reserved > 0 ? ' · ' + money(res.reserved) + ' reserved' : '') + ' (paper)', 'success',
            ui.showPositions ? { onClick: function () { ui.showPositions('pending'); }, hint: 'See it under Pending orders' } : null);
        } else {
          ui.toast(res.duplicate ? 'Order already processed' : res.asMarket ? 'Order placed at market' : res.limitFilled ? 'Limit order filled' : 'Order placed',
            (buy ? 'Bought ' : 'Sold ') + res.qty + ' ' + res.symbol + ' @ ' + money(res.price) + ' (paper)', 'success');
        }
        renderTrade(ctx);
      });
    });
  }

  function render(panel, ctx) {
    if (panel === 'calendar') { active = { panel: panel, ctx: ctx }; calWeek = null; calPicker = false; calPickMonth = null; calFocus = null; renderCalendar(ctx); return true; }   // opening it always starts on this week, picker closed
    if (panel === 'trade' && ctx.trade) { active = { panel: panel, ctx: ctx }; openSearch = null; renderTrade(ctx); return true; }
    if (panel === 'alerts') {
      active = { panel: panel, ctx: ctx };
      /* opening it starts fresh; on a stock's own page (Overview / Chart) that stock is already picked */
      var own = ctx.trade && !ctx.trade.searchable && ctx.trade.symbol ? String(ctx.trade.symbol).toUpperCase() : null;
      alertDraft = { symbol: own, op: 'above', price: '', auto: false, query: '' };
      alertFocus = null; openSearch = null;
      if (own && D().setWatch) D().setWatch('alert-draft', [own]);                                   // its live price
      renderAlerts(ctx);
      return true;
    }
    return false;
  }

  global.LEVERAGE_TOOLS = { render: render };
})(window);
