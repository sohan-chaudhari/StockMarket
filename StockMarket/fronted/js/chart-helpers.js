/* ==========================================================
   LEVERAGE — SHARED CHART & HEATMAP HELPERS
   Line/Area Chart (Image 7 style) + Gradient Heatmap (Image 8)
   ========================================================== */
(function (global) {
  function renderLineAreaChart(container, points, opts) {
    if (!container || !points || !points.length) return null;
    opts = opts || {};
    var isPositive = opts.isPositive !== false;
    var strokeColor = isPositive ? '#2EB8A8' : '#F23645'; // line a touch brighter than the text green (#26A69A)
    var topFill = isPositive ? 'rgba(38, 166, 154, 0.24)' : 'rgba(242, 54, 69, 0.24)';
    var botFill = isPositive ? 'rgba(38, 166, 154, 0.01)' : 'rgba(242, 54, 69, 0.01)';

    container.classList.toggle('is-red', !isPositive);
    container.innerHTML = '';

    if (global.LightweightCharts && typeof global.LightweightCharts.createChart === 'function') {
      var chart = global.LightweightCharts.createChart(container, {
        width: container.clientWidth || 500,
        height: container.clientHeight || 220,
        layout: {
          background: { type: 'solid', color: 'transparent' },
          textColor: '#83838D',
          fontFamily: "'JetBrains Mono', 'Geist', monospace",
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
        timeScale: {
          borderColor: 'rgba(255,255,255,0.08)',
          timeVisible: true,
          secondsVisible: false,
          fixLeftEdge: false,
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
        series.setData(hist.concat(points).map(function (p) { return { time: p.time, value: p.close }; }));
        // show the chosen period; earlier bars are one scroll / zoom-out away
        var showMain = function () {
          if (hist.length) chart.timeScale().setVisibleLogicalRange({ from: hist.length - 0.5, to: hist.length + points.length + 1 });
          else chart.timeScale().fitContent();
        };
      }
      showMain();
      requestAnimationFrame(function () {
        if (container.clientWidth) showMain();
      });

      var ro = new ResizeObserver(function () {
        if (!container.clientWidth) return;
        chart.applyOptions({ width: container.clientWidth, height: container.clientHeight || 220 });
      });
      ro.observe(container);
      return { chart: chart, series: series, destroy: function () { ro.disconnect(); chart.remove(); } };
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
