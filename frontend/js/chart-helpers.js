/* ==========================================================
   LEVERAGE — SHARED CHART & HEATMAP HELPERS
   Line/Area Chart (Image 7 style) + Gradient Heatmap (Image 8)
   ========================================================== */
(function (global) {
  /* ---- x-axis labels per Overview / mini-chart range ----
     Point times are "IST wall clock as UTC seconds", so the UTC getters below ARE the IST date and time.
       1D   one session, clock times                    09:15  10:30 ...
       1W   five sessions, DATES only, no clock times    Mon 7  Tue 8 ...
       1M   daily bars: dates, the month name at a month change     10 Nov  17 Nov  Dec  8 Dec
       1Y   daily bars: month names, the year at January              Jan 2026  Feb  Mar ...
       ALL  weekly bars: years (month names when zoomed in)           2003  2010  2020
     A label depends only on the mark itself (never on the zoom): the library caches each label by its mark. */
  var MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  var DOW = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  function p2(n) { return n < 10 ? '0' + n : '' + n; }
  function axisFor(range, firstOfDay) {
    var TM = (global.LightweightCharts && global.LightweightCharts.TickMarkType) || { Year: 0, Month: 1, DayOfMonth: 2, Time: 3, TimeWithSeconds: 4 };
    function parts(t) {
      var sec = typeof t === 'number' ? t : (t && t.year ? Date.UTC(t.year, t.month - 1, t.day) / 1000 : NaN);
      if (!isFinite(sec)) return null;
      var d = new Date(sec * 1000);
      return { y: d.getUTCFullYear(), m: d.getUTCMonth(), d: d.getUTCDate(), w: d.getUTCDay(), hh: d.getUTCHours(), mm: d.getUTCMinutes() };
    }
    function tick(time, type) {
      var p = parts(time);
      if (!p) return '';
      if (range === '1D') {
        if (type === TM.Time || type === TM.TimeWithSeconds) return p2(p.hh) + ':' + p2(p.mm);
        return p.d + ' ' + MON[p.m];                                           // first mark of the session
      }
      if (range === '1W') {
        if (type === TM.Time || type === TM.TimeWithSeconds) return '';
        if (firstOfDay && !firstOfDay[time]) return '';                         // one date per session, on its first point
        return DOW[p.w] + ' ' + p.d + (p.d === 1 || type === TM.Month || type === TM.Year ? ' ' + MON[p.m] : '');
      }
      if (type === TM.Year) return '' + p.y;
      if (type === TM.Month) return range === '1Y' || range === 'ALL' ? MON[p.m] : (p.m === 0 ? MON[p.m] + ' ' + p.y : MON[p.m]);
      if (type === TM.Time || type === TM.TimeWithSeconds) return '';
      if (range === '1M') return p.d + ' ' + MON[p.m];
      return range === '1Y' ? p.d + ' ' + MON[p.m] : MON[p.m];                  // 1Y zoomed in: dates; ALL zoomed in: months
    }
    function cross(time) {
      var p = parts(time);
      if (!p) return '';
      var day = DOW[p.w] + ' ' + p2(p.d) + ' ' + MON[p.m] + ' ' + p.y;
      if (range === '1D' || range === '1W') return day + '  ' + p2(p.hh) + ':' + p2(p.mm);
      if (range === 'ALL') return 'Week of ' + p2(p.d) + ' ' + MON[p.m] + ' ' + p.y;
      return day;
    }
    return { tick: tick, cross: cross, timeVisible: range === '1D' };
  }

  /* Candle-size axis (opts.bar = 'D' | 'W' | 'M'): DATES ONLY, never a clock time.
       daily   Dec | 8 Dec | 15 Dec ...   year at January      weekly  same, 'Week of 07 Dec 2026' on the crosshair
       monthly Jan | Apr | Jul ...        year at January      */
  function axisForBars(bar) {
    var TM = (global.LightweightCharts && global.LightweightCharts.TickMarkType) || { Year: 0, Month: 1, DayOfMonth: 2, Time: 3, TimeWithSeconds: 4 };
    function parts(t) {
      var sec = typeof t === 'number' ? t : (t && t.year ? Date.UTC(t.year, t.month - 1, t.day) / 1000 : NaN);
      if (!isFinite(sec)) return null;
      var d = new Date(sec * 1000);
      return { y: d.getUTCFullYear(), m: d.getUTCMonth(), d: d.getUTCDate(), w: d.getUTCDay() };
    }
    function tick(time, type) {
      var p = parts(time);
      if (!p) return '';
      if (type === TM.Year) return '' + p.y;
      if (type === TM.Month) return MON[p.m];
      return bar === 'M' ? MON[p.m] : p.d + ' ' + MON[p.m];
    }
    function cross(time) {
      var p = parts(time);
      if (!p) return '';
      if (bar === 'M') return MON[p.m] + ' ' + p.y;
      if (bar === 'W') return 'Week of ' + p2(p.d) + ' ' + MON[p.m] + ' ' + p.y;
      return DOW[p.w] + ' ' + p2(p.d) + ' ' + MON[p.m] + ' ' + p.y;
    }
    return { tick: tick, cross: cross, timeVisible: false };
  }

  function renderLineAreaChart(container, points, opts) {
    if (!container || !points || !points.length) return null;
    opts = opts || {};
    var isPositive = opts.isPositive !== false;
    var strokeColor = isPositive ? '#2EB8A8' : '#F23645'; // line a touch brighter than the text green (#26A69A)
    var topFill = isPositive ? 'rgba(38, 166, 154, 0.24)' : 'rgba(242, 54, 69, 0.24)';
    var botFill = isPositive ? 'rgba(38, 166, 154, 0.01)' : 'rgba(242, 54, 69, 0.01)';

    container.classList.toggle('is-red', !isPositive);
    container.innerHTML = '';
    var destroyed = false, lazyReady = false;
    var firstOfDay = null;
    if (opts.range === '1W') {
      firstOfDay = {};
      var seenDay = {};
      (opts.history || []).concat(points).forEach(function (p) {
        var dk = Math.floor(p.time / 86400);
        if (!seenDay[dk]) { seenDay[dk] = 1; firstOfDay[p.time] = 1; }
      });
    }
    var axis = opts.bar ? axisForBars(opts.bar) : (opts.range ? axisFor(opts.range, firstOfDay) : null);

    if (global.LightweightCharts && typeof global.LightweightCharts.createChart === 'function') {
      var chart = global.LightweightCharts.createChart(container, {
        width: container.clientWidth || 500,
        height: container.clientHeight || 220,
        layout: {
          background: { type: 'solid', color: 'transparent' },
          textColor: '#83838D',
          fontFamily: "'Geist', 'Inter', monospace",
          fontSize: 11
        },
        grid: {
          vertLines: { color: 'rgba(255,255,255,0.04)', style: 3 },
          horzLines: { color: 'rgba(255,255,255,0.05)', style: 3 }
        },
        rightPriceScale: {
          borderColor: 'rgba(255,255,255,0.08)',
          scaleMargins: { top: 0.18, bottom: 0.12 }
        },
        localization: axis ? { timeFormatter: axis.cross } : {},
        timeScale: {
          borderColor: 'rgba(255,255,255,0.08)',
          timeVisible: axis ? axis.timeVisible : true,
          tickMarkFormatter: axis ? axis.tick : undefined,
          secondsVisible: false,
          fixLeftEdge: !!opts.bar,                         // candle-size charts stop at the first stored bar
          fixRightEdge: false,
          rightOffset: 2,
          minBarSpacing: 0.02
        },
        crosshair: {
          vertLine: { color: 'rgba(255,255,255,0.22)', labelBackgroundColor: '#1E1E21' },
          horzLine: { color: 'rgba(255,255,255,0.22)', labelBackgroundColor: '#1E1E21' }
        },
        handleScroll: !opts.compact,
        handleScale: !opts.compact
      });

      var series;
      var showMain = function () { chart.timeScale().fitContent(); };
      if (opts.mode === 'candle') {
        series = chart.addCandlestickSeries({
          upColor: '#26A69A',
          downColor: '#F23645',
          borderUpColor: '#26A69A',
          borderDownColor: '#F23645',
          wickUpColor: '#26A69A',
          wickDownColor: '#F23645'
        });
        series.setData(points);
      } else {
        // One colour for the whole line, chosen by the stock's overall direction:
        // green when it is up, red when it is down, with a shade of the same colour under the line.
        series = chart.addAreaSeries({
          lineColor: strokeColor,
          topColor: isPositive ? 'rgba(38, 166, 154, 0.38)' : 'rgba(242, 54, 69, 0.38)',
          bottomColor: botFill,
          lineWidth: 2,
          priceLineVisible: true,
          lastValueVisible: true,
          priceLineColor: strokeColor
        });
        var hist = (opts.history && opts.history.length) ? opts.history : [];
        var all = hist.concat(points);
        series.setData(all.map(function (p) { return { time: p.time, value: p.close }; }));
        // opts.onHover(bar | null): the bar under the pointer (null when it leaves) - lets a page show that bar's O / H / L / C / V
        if (typeof opts.onHover === 'function') {
          var byTime = null, byLen = -1;
          chart.subscribeCrosshairMove(function (m) {
            if (destroyed) return;
            if (!byTime || byLen !== all.length) {                     // rebuilt when older bars were loaded in
              byTime = {}; byLen = all.length;
              all.forEach(function (p) { byTime[p.time] = p; });
            }
            opts.onHover(m && m.time != null && byTime[m.time] ? byTime[m.time] : null);
          });
        }
        // show the chosen period; earlier bars are one scroll / zoom-out away
        showMain = function () {
          if (opts.visibleBars && opts.visibleBars < all.length) chart.timeScale().setVisibleLogicalRange({ from: all.length - opts.visibleBars - 0.5, to: all.length + 1 });
          else if (hist.length) chart.timeScale().setVisibleLogicalRange({ from: hist.length - 0.5, to: hist.length + points.length + 1 });
          else chart.timeScale().fitContent();
        };
        // opts.onVisible(bars): called (debounced) with the bars currently in view, so Peak / Low / Avg follow the scrolling
        if (typeof opts.onVisible === 'function') {
          var visTimer = null;
          chart.timeScale().subscribeVisibleLogicalRangeChange(function (r) {
            if (destroyed || !r) return;
            clearTimeout(visTimer);
            visTimer = setTimeout(function () {
              if (destroyed) return;
              var a = Math.max(0, Math.ceil(r.from)), b = Math.min(all.length - 1, Math.floor(r.to));
              if (b >= a) opts.onVisible(all.slice(a, b + 1));
            }, 60);
          });
        }
        // lazy loading: when the left edge nears the first loaded bar, fetch the next older page and keep the view where it was
        if (typeof opts.loadOlder === 'function') {
          var more = opts.hasMore !== false, busy = false;
          chart.timeScale().subscribeVisibleLogicalRangeChange(function (r) {
            if (destroyed || !lazyReady || !r || busy || !more || r.from > 12) return;
            busy = true;
            opts.loadOlder().then(function (res) {
              busy = false;
              if (destroyed || !res || !res.points) { more = false; return; }
              var added = res.points.length - all.length;
              if (added <= 0) { more = false; return; }
              all = res.points;
              series.setData(all.map(function (p) { return { time: p.time, value: p.close }; }));
              chart.timeScale().setVisibleLogicalRange({ from: r.from + added, to: r.to + added });
              more = res.hasMore !== false;
              if (typeof opts.onOlder === 'function') opts.onOlder(res);
            }, function () { busy = false; });
          });
        }
      }
      showMain();
      requestAnimationFrame(function () {
        if (container.clientWidth) showMain();
        setTimeout(function () { lazyReady = true; }, 80);               // scroll-left loading starts only after the opening view is set
      });

      var ro = new ResizeObserver(function () {
        if (!container.clientWidth) return;
        chart.applyOptions({ width: container.clientWidth, height: container.clientHeight || 220 });
      });
      ro.observe(container);
      /* up-down arrow over the price axis, left-right arrow over the time axis (same as the main chart page) */
      function axisCursor(e) {
        var r = container.getBoundingClientRect(), x = e.clientX - r.left, y = e.clientY - r.top, aw = 60, th = 26;
        try { aw = chart.priceScale('right').width() || 60; th = chart.timeScale().height() || 26; } catch (err) {}
        var onPrice = x >= container.clientWidth - aw;
        container.classList.toggle('lt-cur-ns', onPrice);
        container.classList.toggle('lt-cur-ew', !onPrice && y >= container.clientHeight - th);
      }
      function axisLeave() { container.classList.remove('lt-cur-ns', 'lt-cur-ew'); }
      container.addEventListener('mousemove', axisCursor); container.addEventListener('mouseleave', axisLeave);
      return { chart: chart, series: series, destroy: function () { destroyed = true; ro.disconnect(); container.removeEventListener('mousemove', axisCursor); container.removeEventListener('mouseleave', axisLeave); axisLeave(); chart.remove(); } };
    }

    // Fallback crisp inline SVG chart if LightweightCharts fails to load
    var w = container.clientWidth || 500;
    var h = container.clientHeight || 220;
    var vals = points.map(function (p) { return p.close; });
    var min = Math.min.apply(null, vals);
    var max = Math.max.apply(null, vals);
    var span = max - min || 1;
    var coords = vals.map(function (v, idx) {
      var x = (idx / (vals.length - 1)) * w;
      var y = h - 16 - ((v - min) / span) * (h - 32);
      return x.toFixed(1) + ',' + y.toFixed(1);
    });
    container.innerHTML =
      '<svg width="100%" height="100%" viewBox="0 0 ' + w + ' ' + h + '" preserveAspectRatio="none">' +
        '<polyline fill="none" stroke="' + strokeColor + '" stroke-width="2.2" points="' + coords.join(' ') + '" />' +
      '</svg>';
    return null;
  }

  // Maps % change to a heat level; colours live in tokens.css (--heat-*).
  function getHeatLevel(pct) {
    if (pct >= 2) return 'pos-3';
    if (pct >= 1) return 'pos-2';
    if (pct > 0.25) return 'pos-1';
    if (pct <= -2) return 'neg-3';
    if (pct <= -1) return 'neg-2';
    if (pct < -0.25) return 'neg-1';
    return 'neutral';
  }

  // Continuous TradingView-style heat colour: neutral grey -> candle green / red, saturating at +/-3%.
  // Same greens/reds as the candles, so the whole app reads as one palette.
  function heatColor(pct) {
    var n = [42, 46, 57], g = [38, 166, 154], r = [242, 54, 69];
    var k = Math.min(Math.abs(pct) / 3, 1), e = pct >= 0 ? g : r;
    var m = function (i) { return Math.round(n[i] + (e[i] - n[i]) * k); };
    return 'rgb(' + m(0) + ',' + m(1) + ',' + m(2) + ')';
  }

  function renderSectorHeatmap(container, sectors, selectedId, onSelect) {
    if (!container) return;
    container.innerHTML = sectors.map(function (s) {
      var sel = s.id === selectedId ? ' is-selected' : '';
      var sizeCls = s.weight === 'xl' ? ' sector-tile--xl' : s.weight === 'tall' ? ' sector-tile--tall' : '';
      var sign = s.pct >= 0 ? '+' : '';
      return (
        '<button type="button" class="sector-tile' + sizeCls + sel + '" data-sector="' + s.id + '" data-heat="' + getHeatLevel(s.pct) + '" style="background:' + heatColor(s.pct) + '" aria-pressed="' + (s.id === selectedId) + '">' +
          '<div class="sector-tile-head">' +
            '<span class="sector-tile-name">' + s.name + '</span>' +
            '<span class="ui-mono sector-tile-index">' + s.indexName + '</span>' +
          '</div>' +
          '<div class="ui-mono sector-tile-pct">' + sign + s.pct.toFixed(2) + '%</div>' +
        '</button>'
      );
    }).join('');

    container.querySelectorAll('.sector-tile').forEach(function (btn) {
      btn.addEventListener('click', function () {
        if (onSelect) onSelect(btn.getAttribute('data-sector'));
      });
    });
  }

  global.LEVERAGE_CHARTS = {
    renderLineAreaChart: renderLineAreaChart,
    renderSectorHeatmap: renderSectorHeatmap
  };
})(window);
