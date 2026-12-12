/* ==========================================================
   LEVERAGE — DASHBOARD CONTROLLER (index.html)
   Minichart, Recommendations, Watchlist Tabs, Right Slide-Over
   Sheet (Trade & Option Chain), P&L Drop-up, Heatmap & News.
   ========================================================== */
(function () {
  var D = window.LEVERAGE_DATA;
  var UI = window.LEVERAGE_UI;
  var C = window.LEVERAGE_CHARTS;

  /* Neutral signal tag: outline pill + coloured dot (green/red stay for prices). */
  function titleCase(str) {
    return String(str).toLowerCase().replace(/(^|\s)([a-z])/g, function (m, sp, c) { return sp + c.toUpperCase(); });
  }
  function ratingTone(rating) {
    var r = String(rating).toUpperCase();
    if (r.indexOf('SELL') >= 0) return 'down';
    if (r.indexOf('BUY') >= 0 || r === 'ACCUMULATE') return 'up';
    return 'neutral';
  }
  function biasTone(bias) {
    var b = String(bias).toLowerCase();
    if (b.indexOf('bull') >= 0) return 'up';
    if (b.indexOf('bear') >= 0) return 'down';
    if (b.indexOf('range') >= 0 || b === 'neutral') return 'neutral';
    return 'watch';
  }
  /* B4: wrap every number inside a text string in the number font.
     B6: one separator everywhere (" · "). */
  var SEP = ' &middot; ';
  function numify(text) {
    return String(text).replace(/\d[\d,]*(?:\.\d+)?%?/g, function (n) { return '<span class="num">' + n + '</span>'; });
  }
  function legsText(legs) {
    return numify(String(legs).replace(/\s+(?:•|\/)\s+/g, ' · '));
  }

  function signalTag(label, tone) {
    return '<span class="ui-signal" data-tone="' + tone + '">' + titleCase(label) + '</span>';
  }
  function stockBox(symbol) {
    return D.logoHtml ? D.logoHtml(symbol) : tickerBox(symbol);
  }
  function tickerBox(symbol) {
    return '<span class="ticker-avatar" aria-hidden="true">' + String(symbol || '').charAt(0) + '</span>';
  }

  var currentIndex = 'NIFTY';
  var currentRange = '1D';
  var selectedSector = 'Banking';
  var activeChartInstance = null;
  var lastBarTime = null;
  var sheetTradeTicker = null;       // the Trade panel starts with nothing picked: the user searches for the stock (it remembers the last pick while this page is open)

  /* price, how many points it is up / down on the day, and the % - one colour for both */
  function paintQuote(inst, pct, pos) {
    var cls = 'ui-mono minichart-chg ' + (pos ? 'ui-text-green' : 'ui-text-red');
    document.getElementById('minichartPrice').textContent = UI.fmtNum(inst.price);
    var d = document.getElementById('minichartDelta'), c = document.getElementById('minichartChange');
    var pts = inst.prevClose ? inst.price - inst.prevClose : 0;
    d.textContent = (pts >= 0 ? '+' : '\u2212') + UI.fmtNum(Math.abs(pts)); d.className = cls;
    c.textContent = (pos ? '+' : '') + pct.toFixed(2) + '%'; c.className = cls;
    if (!hoverBar) paintOhlc(null);
  }

  /* O / H / L / C / V under the chart: the day's values, or the bar under the pointer */
  var hoverBar = null;
  function fmtVolume(v) { return v >= 1e9 ? (v / 1e9).toFixed(2) + 'B' : v >= 1e6 ? (v / 1e6).toFixed(2) + 'M' : v >= 1e3 ? (v / 1e3).toFixed(1) + 'K' : String(Math.round(v)); }
  function paintOhlc(b) {
    var inst = D.findInstrument(currentIndex);
    var o = b ? b.open : (inst.open || inst.prevClose || inst.price), h = b ? b.high : (inst.high || inst.price), l = b ? b.low : (inst.low || inst.price);
    var c = b ? b.close : inst.price, v = b ? b.volume : inst.volume;
    document.getElementById('mcO').textContent = UI.fmtNum(o);
    document.getElementById('mcH').textContent = UI.fmtNum(h);
    document.getElementById('mcL').textContent = UI.fmtNum(l);
    var cEl = document.getElementById('mcC'); cEl.textContent = UI.fmtNum(c); cEl.style.color = c >= o ? 'var(--market-green)' : 'var(--market-red)';
    document.getElementById('mcV').textContent = v > 0 ? fmtVolume(v) : '\u2014';
  }

  function renderMinichart() {
    var inst = D.findInstrument(currentIndex);
    var pct = D.pctChange(inst);
    var pos = pct >= 0;

    paintQuote(inst, pct, pos);
    document.getElementById('minichartOpenLink').href = 'overview.html?ticker=' + encodeURIComponent(currentIndex);

    var token = ++miniToken, wantIndex = currentIndex, wantRange = currentRange;
    var box = document.getElementById('minichartContainer');
    D.getSeries(wantIndex, wantRange).then(function (res) {
      if (token !== miniToken) return;                          // a newer index / range was picked meanwhile
      var series = res.points;
      if (activeChartInstance && activeChartInstance.destroy) { activeChartInstance.destroy(); activeChartInstance = null; }
      lastBarTime = series.length ? series[series.length - 1].time : null;
      if (!series.length) {
        box.innerHTML = '<div class="ui-empty" style="padding:50px 0;"><p>' + (res.error ? 'Could not load chart data.' : 'No chart data for this range yet.') + '</p></div>';
        return;
      }
      hoverBar = null; paintOhlc(null);

      activeChartInstance = C.renderLineAreaChart(
        box, series,
        { isPositive: pos, compact: false, mode: 'area', history: res.history, range: wantRange,
          bar: res.bar, visibleBars: res.visibleBars, hasMore: res.hasMore, onHover: function (b) { hoverBar = b; paintOhlc(b); },
          loadOlder: res.bar ? function () { return D.getOlderSeries(wantIndex, wantRange); } : null }
      );
    });
  }
  var miniToken = 0;

  function renderRecommendations() {
    var hasScores = D.STOCKS.some(function (s) { return s.aiScore != null; });
    var recPool = hasScores || D.mode !== 'live' ? D.STOCKS : D.moversList('gainers', 'ALL');   // live: today's real gainers (large caps)
    var recTitle = document.getElementById('stockRecTitle');
    if (recTitle) recTitle.textContent = hasScores ? 'Stock Recommendations' : 'Top Gainers Today';   // no AI scores from the backend yet
    var midOpt = document.querySelector('#minichartIndexSelect option[value="MIDCAP"]');
    if (midOpt && D.mode === 'live') midOpt.textContent = 'MIDCAP SELECT';
    var topRecs = recPool.slice().sort(hasScores
      ? function (a, b) { return (b.aiScore || 0) - (a.aiScore || 0); }
      : function (a, b) { return D.pctChange(b) - D.pctChange(a); }).slice(0, 3);
    document.getElementById('stockRecList').innerHTML = topRecs.map(function (s) {
      var pct = D.pctChange(s);
      var pos = pct >= 0;
      return (
        '<a class="dash-row" href="overview.html?ticker=' + s.symbol + '">' +
          '<div class="dash-row-left">' +
            stockBox(s.symbol) +
            '<div class="dash-row-main">' +
              '<div class="dash-row-title"><span class="dash-row-sym">' + s.symbol + '</span>' + (s.rating ? signalTag(s.rating, ratingTone(s.rating)) : '') + '</div>' +
              '<div class="dash-row-meta">' + (s.target != null
                ? 'Target <span class="num">₹' + UI.fmtNum(s.target, 0) + '</span>' + SEP + 'Score <span class="num">' + s.aiScore + '%</span>'
                : '<span class="num">' + (s.sector || s.name || '') + '</span>') + '</div>' +
            '</div>' +
          '</div>' +
          '<div class="dash-row-right">' +
            '<div class="ui-mono dash-row-value">₹' + UI.fmtNum(s.price) + '</div>' +
            '<div class="ui-mono dash-row-sub ' + (pos ? 'ui-text-green' : 'ui-text-red') + '">' + (pos ? '+' : '') + pct.toFixed(2) + '%</div>' +
          '</div>' +
        '</a>'
      );
    }).join('');
  }

  function renderOptionsSignals() {
    document.getElementById('optionsSignalList').innerHTML = D.OPTIONS_SIGNALS.slice(0, 2).map(function (o) {
      return (
        '<a class="dash-row" href="options.html">' +
          '<div class="dash-row-left dash-row-left--top">' +
            tickerBox(o.underlying) +
            '<div class="dash-row-main dash-row-main--fill">' +
              '<div class="dash-row-split">' +
                '<span class="dash-row-title"><span class="dash-row-sym">' + o.underlying + '</span>' + SEP + o.strategy + '</span>' +
                signalTag(o.bias, biasTone(o.bias)) +
              '</div>' +
              '<div class="dash-row-meta">' + legsText(o.legs) + '</div>' +
              '<div class="dash-row-split ui-text-muted dash-row-sub" style="margin-top:6px;">' +
                '<span>PoP <span class="num" style="color:var(--text-primary);">' + o.pop + '%</span></span>' +
                '<span>R:R ' + numify(o.rr) + '</span>' +
              '</div>' +
            '</div>' +
          '</div>' +
        '</a>'
      );
    }).join('');
  }

  /* A7: next NIFTY weekly expiry (Tuesday 15:30 IST) above the option ideas */
  var WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  var MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  function renderExpiryNote() {
    var el = document.getElementById('expiryNote');
    if (!el || !D.getNextWeeklyExpiry) return;
    var ex = D.getNextWeeklyExpiry();
    var d = ex.date;
    var dateTxt = WEEKDAYS[d.getUTCDay()] + ', ' + d.getUTCDate() + ' ' + MONTHS[d.getUTCMonth()];
    var urgency = ex.daysAhead === 0 ? 'today' : ex.daysAhead === 1 ? 'soon' : 'later';
    var when = urgency === 'today' ? 'Today, 15:30 IST' : urgency === 'soon' ? 'Tomorrow · ' + dateTxt : dateTxt;
    el.setAttribute('data-urgency', urgency);
    el.innerHTML =
      '<span class="expiry-note-dot" aria-hidden="true"></span>' +
      '<span>NIFTY weekly expiry</span>' +
      '<span class="expiry-note-when">' + when + '</span>';
  }

  function renderMfRecs() {
    document.getElementById('mfRecList').innerHTML = D.MUTUAL_FUNDS.slice(0, 2).map(function (m) {
      return (
        '<a class="dash-row" href="mf.html?fund=' + m.id + '">' +
          '<div class="dash-row-left">' +
            tickerBox(m.name) +
            '<div class="dash-row-main">' +
              '<div class="dash-row-title">' + m.name + '</div>' +
              '<div class="dash-row-meta">' + m.category + SEP + 'Sharpe <span class="num">' + m.sharpe + '</span></div>' +
            '</div>' +
          '</div>' +
          '<div class="dash-row-right">' +
            '<div class="ui-mono ui-text-green dash-row-value">+' + m.cagr3Y + '%</div>' +
            '<div class="dash-row-sub ui-text-muted">3Y CAGR</div>' +
          '</div>' +
        '</a>'
      );
    }).join('');
  }

  /* === Right Slide-Over Sheet (TRADE / OPTION CHAIN) === */
  function renderSheetContent(panel) {
    var titleEl = document.getElementById('sheetTitle');
    var descEl = document.getElementById('sheetDesc');
    var bodyEl = document.getElementById('sheetBody');
    var footEl = document.getElementById('sheetFooter');

    // Calendar + Alerts are shared tool panels (tool-panels.js)
    if (LEVERAGE_TOOLS.render(panel, { titleEl: titleEl, descEl: descEl, bodyEl: bodyEl, footEl: footEl,
      trade: { symbol: sheetTradeTicker, searchable: true, onSymbol: function (sym) { sheetTradeTicker = sym; } } })) return;

    if (panel === 'option-chain') {
      titleEl.textContent = 'Quick Option Chain';
      descEl.textContent = 'NIFTY Weekly Strikes · ATM Highlighted';
      var nifty = D.findInstrument('NIFTY');
      bodyEl.innerHTML =
        '<div class="ui-alert" style="padding:8px 10px;">' +
          '<span class="ui-alert-icon">' + window.LEVERAGE_ICONS.svg('layers', 15) + '</span>' +
          '<div><div class="ui-alert-title">NIFTY Spot: <span class="ui-mono">' + UI.fmtNum(nifty.price) + '</span></div>' +
          '<div class="ui-alert-desc">PCR: 1.18 (Mild Bullish) &middot; Max Pain: 24,700</div></div>' +
        '</div>' +
        '<div class="ui-table-wrap">' +
          '<table class="ui-table" style="font-size:12px;">' +
            '<thead><tr><th class="is-num">CE LTP</th><th style="text-align:center;">Strike</th><th class="is-num">PE LTP</th></tr></thead>' +
            '<tbody>' +
            D.OPTION_CHAIN.slice(2, 8).map(function (r) {
              var atm = Math.abs(r.strike - nifty.price) < 40;
              return (
                '<tr style="' + (atm ? 'background:var(--brand-soft);' : '') + '">' +
                  '<td class="is-num ui-text-green">' + r.ceLTP.toFixed(1) + '</td>' +
                  '<td style="text-align:center;font-weight:700;" class="ui-mono">' + r.strike + (atm ? '<span class="ui-badge ui-badge--default oc-atm-badge">ATM</span>' : '') + '</td>' +
                  '<td class="is-num ui-text-red">' + r.peLTP.toFixed(1) + '</td>' +
                '</tr>'
              );
            }).join('') +
            '</tbody>' +
          '</table>' +
        '</div>';
      footEl.innerHTML = '<a href="options.html" class="ui-btn ui-btn--primary" style="width:100%;">Open Full Option Chain</a>';
      return;
    }
  }

  /* === Lower Heatmap + Sector Movers === */
  function renderBreadth() {                                      // advance / decline count (was on the Market page)
    var br = D.breadth(), adv = br.adv, dec = br.dec;
    document.getElementById('advCount').textContent = adv + ' Advances';
    document.getElementById('decCount').textContent = dec + ' Declines';
    document.getElementById('advBar').style.width = (br.total ? (adv / br.total) * 100 : 0).toFixed(0) + '%';
  }
  function renderHeatmapSection() {
    renderBreadth();
    C.renderSectorHeatmap(document.getElementById('dashboardHeatmap'), D.SECTORS, selectedSector, function (secId) {
      selectedSector = secId;
      renderHeatmapSection();
    });

    var secObj = D.SECTORS.find(function (s) { return s.id === selectedSector; }) || D.SECTORS[0];
    document.getElementById('selectedSectorTitle').textContent = secObj.name + ' Movers';
    var badge = document.getElementById('selectedSectorBadge');
    badge.textContent = (secObj.pct >= 0 ? '+' : '') + secObj.pct.toFixed(2) + '%';
    badge.className = 'ui-mono ' + (secObj.pct >= 0 ? 'ui-text-green' : 'ui-text-red');

    var stocks = D.sectorStocks(selectedSector);
    document.getElementById('sectorMoversList').innerHTML = !stocks.length
      ? '<div class="ui-empty" style="padding:16px;"><p>No per-stock breakdown for this index yet.</p></div>'
      : stocks.map(function (s) {
      var pct = D.pctChange(s);
      var pos = pct >= 0;
      return (
        '<a class="dash-row" href="overview.html?ticker=' + s.symbol + '">' +
          '<div class="dash-row-left">' +
            stockBox(s.symbol) +
            '<div class="dash-row-main"><div class="dash-row-title"><span class="dash-row-sym">' + s.symbol + '</span></div><div class="dash-row-meta">' + s.name + '</div></div>' +
          '</div>' +
          '<div class="dash-row-right"><div class="ui-mono dash-row-value">₹' + UI.fmtNum(s.price) + '</div><div class="ui-mono dash-row-sub ' + (pos ? 'ui-text-green' : 'ui-text-red') + '">' + (pos ? '+' : '') + pct.toFixed(2) + '%</div></div>' +
        '</a>'
      );
    }).join('');
  }

  /* === Top News === */
  function renderNewsSection() {
    if (D.use) D.use('news');
    var topNews = D.NEWS_ITEMS.slice(0, 6);
    document.getElementById('dashboardNewsList').innerHTML = !topNews.length
      ? '<div class="ui-empty" style="padding:16px;"><p>No headlines right now.</p></div>'
      : topNews.map(function (n) {
      var tone = biasTone(n.sentiment);
      var score = n.score !== undefined ? n.score : (tone === 'up' ? 82 : tone === 'down' ? 35 : 55);
      var scoreCls = tone === 'up' ? 'ui-text-green' : tone === 'down' ? 'ui-text-red' : 'ui-text-secondary';
      return (
        '<div class="dash-row news-row" role="button" tabindex="0" data-news-id="' + n.id + '">' +
          '<div class="news-main">' +
            '<div class="news-title">' + n.title + '</div>' +
            '<div class="news-meta">' +
              '<span class="news-ticker">' + n.ticker + '</span>' +
              '<span aria-hidden="true">&middot;</span><span>' + n.category + '</span>' +
              '<span aria-hidden="true">&middot;</span><span>' + n.time + '</span>' +
            '</div>' +
          '</div>' +
          '<div class="news-score">' +
            signalTag(n.sentiment, tone) +
            '<span class="ui-mono news-score-val ' + scoreCls + '">Score <span class="num">' + score + '%</span></span>' +
          '</div>' +
        '</div>'
      );
    }).join('');

    document.querySelectorAll('#dashboardNewsList [data-news-id]').forEach(function (el) {
      el.addEventListener('click', function () {
        var item = D.newsById(el.getAttribute('data-news-id'));
        if (!item) return;
        var sEl = document.getElementById('newsModalSentiment');
        sEl.textContent = titleCase(item.sentiment);
        sEl.className = 'ui-signal';
        sEl.setAttribute('data-tone', biasTone(item.sentiment));
        document.getElementById('newsModalTitle').innerHTML = item.title;
        document.getElementById('newsModalMeta').textContent = item.ticker + ' · ' + item.category + ' · ' + item.time;
        document.getElementById('newsModalBody').innerHTML = item.body;
        document.getElementById('newsModalTickerLink').href = 'overview.html?ticker=' + encodeURIComponent(item.ticker === 'MARKET' ? 'NIFTY' : item.ticker);
        UI.openDialog('newsReaderBackdrop');
      });
      el.addEventListener('keydown', function (e) {
        if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); el.click(); }
      });
    });
  }

  window.addEventListener('leverage:news', function () { try { renderNewsSection(); } catch (e) {} });

  /* === Boot === */
  document.addEventListener('DOMContentLoaded', function () {
    UI.initShell({ activeNav: 'home', showBack: false, showQuickActions: true });

    document.querySelectorAll('#minichartRangeGroup [data-range]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        currentRange = btn.getAttribute('data-range');
        document.querySelectorAll('#minichartRangeGroup .ui-toggle-btn').forEach(function (b) {
          b.classList.toggle('is-active', b === btn);
        });
        renderMinichart();
      });
    });

    UI.initRightSheet({
      onPanelChange: function (panel) { renderSheetContent(panel); }
    });

    document.getElementById('closeNewsModalBtn').addEventListener('click', function () { UI.closeDialog('newsReaderBackdrop'); });
    document.getElementById('newsReaderBackdrop').addEventListener('click', function (e) {
      if (e.target.id === 'newsReaderBackdrop') UI.closeDialog('newsReaderBackdrop');
    });

    document.getElementById('minichartIndexSelect').addEventListener('change', function (e) {
      currentIndex = e.target.value;
      renderMinichart();
    });

    renderMinichart();
    renderRecommendations();
    renderExpiryNote();
    renderOptionsSignals();
    renderMfRecs();
    renderHeatmapSection();
    renderNewsSection();

    // Watchlist + Top Movers: the shared pinned side panel (see side-panel.js)
    LEVERAGE_SIDEPANEL.init({});

    D.onTick(function () {
      renderExpiryNote();
      UI.updateAuthHeaderUI();
    });
    (D.onPriceTick || D.onTick)(function () {                       // index price + mini chart follow every live tick (throttled)
      var inst = D.findInstrument(currentIndex);
      var pct = D.pctChange(inst);
      var pos = pct >= 0;
      paintQuote(inst, pct, pos);
      if (activeChartInstance && activeChartInstance.series && lastBarTime) {
        activeChartInstance.series.update({ time: lastBarTime, value: inst.price });
      }
    });
  });
})();
