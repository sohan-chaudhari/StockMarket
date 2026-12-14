import React, { useEffect, useRef } from 'react';
import { createChart, ColorType, CandlestickSeries } from 'lightweight-charts';
import { LineChart, Clock } from 'lucide-react';

// OI-wall colours. createPriceLine() draws on canvas, so these MUST be concrete
// colours — a CSS var() is silently invalid there and the library falls back to
// its default light blue (unreadable label). Label backgrounds are darker than
// the line so white text keeps a >5:1 contrast ratio.
const CALL_WALL_LINE = '#DD6B20';
const CALL_WALL_LABEL = '#C2410C';
const PUT_WALL_LINE = '#3B82F6';
const PUT_WALL_LABEL = '#1D4ED8';

export const OptionsChart = ({ 
    ohlcData = [], 
    smcData = {}, 
    title = "", 
    symbol = "",
    oiWallData = {},
    loading = false,
    loadingSymbol = "",
    ohlcRev = 0,
    resetKey = 0,
}) => {
    const chartContainerRef = useRef();
    const chartRef = useRef(null);
    const seriesRef = useRef(null);
    const priceLinesRef = useRef([]);
    const fullDataRef = useRef([]);
    const hasFittedRef = useRef(false);
    const lastOhlcRevRef = useRef(ohlcRev);
    const lastResetKeyRef = useRef(resetKey);
    const prevSymbolRef = useRef('');
    const oiLinesRef = useRef([]);

    // RENDER TRACE (Step 3 of diagnostics)
    console.log('[OptionsChart] RENDER symbol:', symbol, 'candles:', ohlcData?.length, 'last_close:', ohlcData?.length > 0 ? ohlcData[ohlcData.length - 1]?.close : 'N/A')

    // 1. Initialize Chart Once
    useEffect(() => {
        if (!chartContainerRef.current) return;

        const chart = createChart(chartContainerRef.current, {
            layout: {
                background: { type: ColorType.Solid, color: '#161b22' },
                textColor: '#c9d1d9',
                attributionLogo: false,
            },
            grid: {
                vertLines: { color: 'rgba(48, 54, 61, 0.5)' },
                horzLines: { color: 'rgba(48, 54, 61, 0.5)' },
            },
            crosshair: { mode: 0 },
            rightPriceScale: {
                borderColor: 'rgba(48, 54, 61, 0.5)',
                autoScale: true,
            },
            timeScale: {
                borderColor: 'rgba(48, 54, 61, 0.5)',
                timeVisible: true,
                secondsVisible: false,
                tickMarkFormatter: (time, tickMarkType) => {
                    if (typeof time !== 'number') return '';
                    const d = new Date((time + 19800) * 1000);
                    const months = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
                    const hhmm = String(d.getUTCHours()).padStart(2, '0') + ':' + String(d.getUTCMinutes()).padStart(2, '0');
                    // P10: every branch used to return a label except Month and Year,
                    // which returned null and fell through to lightweight-charts' own
                    // formatter — that mix produced hybrid ticks like "11:00 Oct" on a
                    // multi-day series. Handle all five tick types explicitly.
                    switch (tickMarkType) {
                        case 0: return String(d.getUTCFullYear());
                        case 1: return months[d.getUTCMonth()];
                        case 2: return d.getUTCDate() + ' ' + months[d.getUTCMonth()];
                        case 3: return hhmm;
                        default: return hhmm + ':' + String(d.getUTCSeconds()).padStart(2, '0');
                    }
                },
            },
            localization: {
                timeFormatter: (time) => {
                    if (typeof time !== 'number') return '';
                    const d = new Date((time + 19800) * 1000);
                    return String(d.getUTCHours()).padStart(2, '0') + ':' + String(d.getUTCMinutes()).padStart(2, '0');
                },
            },
            width: chartContainerRef.current.clientWidth,
            height: 400,
        });

        chartRef.current = chart;

        let candleSeries;
        try {
            if (typeof chart.addSeries === 'function' && CandlestickSeries) {
                candleSeries = chart.addSeries(CandlestickSeries, {
                    upColor: '#2ea043',
                    downColor: '#da3633',
                    borderVisible: false,
                    wickUpColor: '#2ea043',
                    wickDownColor: '#da3633',
                });
            } else if (typeof chart.addCandlestickSeries === 'function') {
                candleSeries = chart.addCandlestickSeries({
                    upColor: '#2ea043',
                    downColor: '#da3633',
                    borderVisible: false,
                    wickUpColor: '#2ea043',
                    wickDownColor: '#da3633',
                });
            }
            seriesRef.current = candleSeries;
        } catch (e) {
            console.error("Failed to init series:", e);
        }

        const resizeObserver = new ResizeObserver(entries => {
            if (!chartContainerRef.current || !chartRef.current) return;
            const newRect = entries[0].contentRect;
            if (newRect.width > 0 && newRect.height > 0) {
                try {
                    chartRef.current.applyOptions({ width: newRect.width, height: newRect.height });
                    // Fix chart disappearing when tab remounts by forcing a refit if data exists
                    if (!hasFittedRef.current && fullDataRef.current.length > 0) {
                        chartRef.current.timeScale().fitContent();
                        hasFittedRef.current = true;
                    }
                } catch(e) { console.warn("ResizeObserver applyOptions error:", e) }
            }
        });
        resizeObserver.observe(chartContainerRef.current);

        return () => {
            resizeObserver.disconnect();
            oiLinesRef.current = [];
            if (chartRef.current) {
                try { chartRef.current.remove(); } catch(e){ console.warn("Chart removal error:", e) }
            }
            chartRef.current = null;
            seriesRef.current = null;
        };
    }, []);

    // 2. Update Data and SMC on change
    useEffect(() => {
        console.log('[TRACE:F7] OptionsChart useEffect FIRED — ohlcData.length:', ohlcData?.length, 'symbol:', symbol)
        if (!chartRef.current || !seriesRef.current) {
            console.log('[TRACE:F7] Chart or series NOT READY yet')
            return;
        }

        // On symbol change: skip stale data (the old data will still be behind
        // the loading overlay), and wait for the fresh payload to arrive.
        if (symbol && symbol !== prevSymbolRef.current) {
            console.log('[TRACE:F7] Symbol CHANGE detected —', prevSymbolRef.current, '->', symbol)
            prevSymbolRef.current = symbol;
            hasFittedRef.current = false;
            fullDataRef.current = [];
            oiLinesRef.current = [];
            return;
        }

        if (!ohlcData || ohlcData.length === 0) {
            console.log('[TRACE:F7] ohlcData EMPTY — skipping')
            return;
        }

        const candleSeries = seriesRef.current;
        if (!candleSeries) return;

        // 2026-11-03: a server restart reconnects the SSE and bumps resetKey.
        // Rebuild the series from scratch (full setData + fit), otherwise the
        // chart kept its previous zoom and showed only the last few bars.
        if (lastResetKeyRef.current !== resetKey) {
            lastResetKeyRef.current = resetKey;
            hasFittedRef.current = false;
            fullDataRef.current = [];
            console.log('[CHART-RESET] resetKey changed — rebuilding the series');
        }

        const currentData = fullDataRef.current;
        const currentLen = currentData.length;

        // 2026-11-03: a history refresh can change bars WITHOUT changing the array
        // length (a backfilled middle bar, a corrected OHLC). The fast path below
        // only compares length + the last candle, so those edits never reached the
        // screen and the chart kept holes. ohlcRev is bumped by the store on every
        // batch merge, which forces the full path for exactly those frames.
        const revChanged = lastOhlcRevRef.current !== ohlcRev;
        lastOhlcRevRef.current = ohlcRev;

        // Fast path: if ohlcData length matches last render and only last candle time changed,
        // skip the expensive map/filter/sort of all 9072 candles.
        // Frontend Fix: use 2-second tolerance on the time comparison. Strict === could
        // fail if the time format drifts (e.g., REST returns seconds, SSE returns millis,
        // or vice versa), causing the chart to fall to the full setData() path which
        // replaces ALL 9000+ candles — this manifests as a visible chart flicker.
        if (!revChanged && currentLen > 0 && ohlcData.length === currentLen) {
            const newLast = ohlcData[ohlcData.length - 1];
            const oldLast = currentData[currentLen - 1];
            let ts = newLast.time;
            let newTime;
            if (typeof ts === 'string' && !ts.endsWith('Z') && !ts.includes('+') && !ts.includes('-', 10)) {
                newTime = Math.floor((new Date(ts + '+05:30').getTime()) / 1000);
            } else {
                newTime = Math.floor(new Date(ts).getTime() / 1000);
            }
            // Frontend Fix: 2-second tolerance prevents the setData() flicker when
            // times disagree by 1-2 seconds due to format drift, ms rounding, or
            // boundary effects.
            if (Math.abs(newTime - oldLast.time) < 2) {
                const formatted = {
                    time: oldLast.time,  // Frontend Fix: use stored time, not freshly computed
                    open: parseFloat(newLast.open),
                    high: parseFloat(newLast.high),
                    low: parseFloat(newLast.low),
                    close: parseFloat(newLast.close),
                };
                if (!isNaN(formatted.time) && formatted.time > 0 && !isNaN(formatted.close)) {
                    console.log('[TRACE:F8] Chart PREV close:', oldLast.close, '→ NEW close:', formatted.close, 'time:', formatted.time, 'trace_id:', newLast.trace_id);
                    candleSeries.update(formatted);
                    currentData[currentLen - 1] = formatted;
                    return;
                }
            } else {
                // Frontend Fix: log when fast path is SKIPPED so we can detect
                // any future flicker source.
                console.warn(`[CANDLE_FLICKER] fast path SKIPPED — newTime=${newTime} oldLast.time=${oldLast.time} delta=${newTime - oldLast.time} trace_id=${newLast.trace_id}`);
            }
        }

        // Full format path: on initial load, symbol switch, or REST batch with new candles
        let formattedData = ohlcData
            .map(d => {
                try {
                    let ts = d.time
                    let time
                    if (typeof ts === 'string' && !ts.endsWith('Z') && !ts.includes('+') && !ts.includes('-', 10)) {
                        time = Math.floor((new Date(ts + '+05:30').getTime()) / 1000)
                    } else {
                        time = Math.floor(new Date(ts).getTime() / 1000)
                    }
                    return {
                        time: time,
                        open: parseFloat(d.open),
                        high: parseFloat(d.high),
                        low: parseFloat(d.low),
                        close: parseFloat(d.close),
                    };
                } catch (e) { console.warn("OHLC data format error:", e); return null; }
            })
            .filter(d => d && !isNaN(d.time) && d.time > 0 && !isNaN(d.close));

        if (formattedData.length < 2) {
            console.log('[TRACE:F7] formattedData < 2 candles — skipping')
            return;
        }

        formattedData.sort((a, b) => a.time - b.time);

        const seenTimes = new Set();
        formattedData = formattedData.filter(d => {
            if (seenTimes.has(d.time)) return false;
            seenTimes.add(d.time);
            return true;
        });

        // 2026-11-03: a much larger payload than the chart currently holds means
        // the store just received the full history (bootstrap / recovery after a
        // failed history fetch). Without re-fitting, the new candles render
        // off-screen and the chart looks like it lost them.
        if (currentLen > 0 && Math.abs(formattedData.length - currentLen) > Math.max(25, currentLen * 0.2)) {
            console.log('[CHART-REFIT] candle count changed', currentLen, '->', formattedData.length);
            hasFittedRef.current = false;
        }
        if (ohlcData.length >= 100 && formattedData.length < ohlcData.length / 2) {
            console.warn('[CHART-DROP] only', formattedData.length, 'of', ohlcData.length, 'candles formatted — malformed rows');
        }

        try {
            const latestCandle = formattedData[formattedData.length - 1];
            
            // Frontend Fix: 2-second tolerance on isJustUpdate check to prevent
            // the full setData() path from being taken when the last candle time
            // is within 2 seconds of the previous render.
            const _prevLastTime = currentData.length > 0 ? currentData[currentData.length - 1].time : null;
            const isJustUpdate = currentData.length > 0 && 
                               Math.abs(latestCandle.time - _prevLastTime) < 2;
            const lastIncomingTrace = ohlcData[ohlcData.length - 1]?.trace_id;
            console.log('[TRACE:F7] Chart UPDATE — isJustUpdate:', isJustUpdate, 'candles_in:', formattedData.length, 'latest_close:', latestCandle.close, 'latest_time:', latestCandle.time, 'trace_id:', lastIncomingTrace)

            if (isJustUpdate) {
                console.log('[TRACE:F8] Chart PREV close:', currentData[currentData.length - 1]?.close, '→ NEW close:', latestCandle.close, 'time:', latestCandle.time, 'trace_id:', lastIncomingTrace);
                candleSeries.update(latestCandle);
                currentData[currentData.length - 1] = latestCandle;
                console.log('[TRACE:F7] Chart — candle UPDATED (same period) trace_id:', lastIncomingTrace)
            } else {
                // Frontend Fix: log every full setData() call so we can detect flicker sources
                console.warn(`[CANDLE_FLICKER] FULL setData() called — prev_last_time=${_prevLastTime} new_last_time=${latestCandle.time} candles_in=${formattedData.length} trace_id=${lastIncomingTrace}`);
                candleSeries.setData(formattedData);
                fullDataRef.current = [...formattedData];
                console.log('[TRACE:F7] Chart — FULL DATA SET, candles:', formattedData.length, 'trace_id:', lastIncomingTrace)
            }
        } catch (e) {
            console.error("[TRACE:F7] Error setting data:", e);
            return;
        }

        // Fix 3: Clear old price lines safely
        if (priceLinesRef.current && priceLinesRef.current.length > 0) {
            priceLinesRef.current.forEach(line => {
                try { candleSeries.removePriceLine(line); } catch(e){ console.warn("SMC price line removal error:", e) }
            });
            priceLinesRef.current = [];
        }

        let lineCount = 0;
        const MAX_PRICE_LINES = 60;
        const addPriceLine = (options) => {
            if (lineCount >= MAX_PRICE_LINES) return;
            try {
                const line = candleSeries.createPriceLine(options);
                if (line) { priceLinesRef.current.push(line); lineCount++; }
            } catch(e) { console.warn("Price line creation error:", e) }
        };

        if (smcData.order_blocks) {
            smcData.order_blocks.forEach(ob => {
                const isMitigated = ob.mitigated === true;
                const baseColor = ob.type === "BULLISH" ? '46, 160, 67' : '218, 54, 51';
                const opacity = isMitigated ? '0.1' : '0.4';
                const color = `rgba(${baseColor}, ${opacity})`;
                const label = ob.type === "BULLISH" ? '+OB' : '-OB';
                
                if (!isNaN(parseFloat(ob.top)) && !isNaN(parseFloat(ob.bottom))) {
                    addPriceLine({
                        price: parseFloat(ob.top), color, lineWidth: isMitigated ? 1 : 2,
                        lineStyle: isMitigated ? 3 : 2, axisLabelVisible: !isMitigated,
                        // Translucent line colours are unusable as label
                        // backgrounds — use a solid shade of the same hue.
                        axisLabelColor: ob.type === "BULLISH" ? '#1E6B45' : '#7F2A2A',
                        axisLabelTextColor: '#FFFFFF',
                        title: isMitigated ? '' : label,
                    });
                    addPriceLine({ price: parseFloat(ob.bottom), color, lineWidth: 1, lineStyle: isMitigated ? 3 : 2, axisLabelVisible: false });
                }
            });
        }

        if (smcData.global_smc && smcData.global_smc.major_obs) {
            // P10: every major OB added an axis label, so four nearby downward
            // magnets stacked four "MAGNET DOWNSIDE" tags on top of each other and
            // over the price axis. One label per direction, de-duplicated by price.
            const magnetLabelled = { bull: 0, bear: 0 };
            const magnetSeen = new Set();
            smcData.global_smc.major_obs.forEach(ob => {
                const isBull = ob.type.includes("BULLISH");
                const color = isBull ? '#5CD68A' : '#E89191';
                const label = isBull ? 'MAGNET UPSIDE' : 'MAGNET DOWNSIDE';

                if (!isNaN(parseFloat(ob.top)) && !isNaN(parseFloat(ob.bottom))) {
                    const side = isBull ? 'bull' : 'bear';
                    const key = side + ':' + Math.round(parseFloat(ob.top));
                    const showLabel = magnetLabelled[side] < 1 && !magnetSeen.has(key);
                    if (showLabel) { magnetLabelled[side] += 1; magnetSeen.add(key); }
                    addPriceLine({ price: parseFloat(ob.top), color, lineWidth: 2, lineStyle: 1, axisLabelVisible: showLabel, axisLabelColor: isBull ? '#1E6B45' : '#7F2A2A', axisLabelTextColor: '#FFFFFF', title: showLabel ? label : '' });
                    addPriceLine({ price: parseFloat(ob.bottom), color: `rgba(${isBull ? '0,243,255' : '255,68,68'}, 0.3)`, lineWidth: 1, lineStyle: 1, axisLabelVisible: false });
                }
            });
        }
        
        if (smcData.fvgs) {
            smcData.fvgs.forEach(fvg => {
                const isMitigated = fvg.mitigated === true;
                const baseColor = fvg.type === "BULLISH" ? '56, 139, 253' : '210, 153, 34';
                const opacity = isMitigated ? '0.1' : '0.4';
                const color = `rgba(${baseColor}, ${opacity})`;
                const label = fvg.type === "BULLISH" ? '+FVG' : '-FVG';

                if (!isNaN(parseFloat(fvg.top)) && !isNaN(parseFloat(fvg.bottom))) {
                    addPriceLine({ price: parseFloat(fvg.top), color, lineWidth: isMitigated ? 1 : 2, lineStyle: isMitigated ? 3 : 0, axisLabelVisible: !isMitigated, title: isMitigated ? '' : label });
                    addPriceLine({ price: parseFloat(fvg.bottom), color, lineWidth: 1, lineStyle: isMitigated ? 3 : 0, axisLabelVisible: false });
                }
            });
        }

        if (smcData.logical_tp && smcData.logical_tp > 0) {
            addPriceLine({ price: parseFloat(smcData.logical_tp), color: '#00ccff', lineWidth: 3, lineStyle: 0, axisLabelVisible: true, axisLabelColor: '#0B5E75', axisLabelTextColor: '#FFFFFF', title: 'TP (Resistance)' });
        }
        if (smcData.logical_sl && smcData.logical_sl > 0) {
            addPriceLine({ price: parseFloat(smcData.logical_sl), color: '#ff3366', lineWidth: 3, lineStyle: 0, axisLabelVisible: true, axisLabelColor: '#9F1239', axisLabelTextColor: '#FFFFFF', title: 'STRUCTURAL FLOOR' });
        }
        if (smcData.optimal_entry && smcData.optimal_entry > 0) {
            addPriceLine({ price: parseFloat(smcData.optimal_entry), color: '#f9f871', lineWidth: 3, lineStyle: 2, axisLabelVisible: true, axisLabelColor: '#7A6A12', axisLabelTextColor: '#FFFFFF', title: 'CORE ACTIVATION ZONE' });
        }

        const markers = [];
        if (smcData.liquidity_sweeps) {
            smcData.liquidity_sweeps.forEach(sw => {
                const t = Math.floor(new Date(sw.time).getTime() / 1000);
                if (!isNaN(t)) {
                    markers.push({ time: t, position: 'belowBar', color: sw.type === "BULLISH" ? '#5CD68A' : '#E89191', shape: sw.type === "BULLISH" ? 'arrowUp' : 'arrowDown', text: 'LIQ SWEEP' });
                }
            });
        }
            
        if (smcData.market_structure_shifts) {
            smcData.market_structure_shifts.forEach(mss => {
                 const t = Math.floor(new Date(mss.time).getTime() / 1000);
                 if (!isNaN(t)) {
                     markers.push({ time: t, position: mss.type === "BULLISH" ? 'belowBar' : 'aboveBar', color: mss.type === "BULLISH" ? '#5CD68A' : '#E89191', shape: 'circle', text: 'MSS' });
                 }
            });
        }
        
        if (markers.length > 0) {
            markers.sort((a,b) => a.time - b.time);
            if (candleSeries && typeof candleSeries.setMarkers === 'function') {
                try { candleSeries.setMarkers(markers); } catch (e) { console.warn("Set markers error:", e) }
            }
        } else {
            if (candleSeries && typeof candleSeries.setMarkers === 'function') {
                try { candleSeries.setMarkers([]); } catch (e) { console.warn("Clear markers error:", e) }
            }
        }

        // Fix 6: fitContent on first payload OR symbol change (hasFittedRef reset)
        if (!hasFittedRef.current) {
            if (chartContainerRef.current && chartContainerRef.current.clientWidth > 0) {
                setTimeout(() => {
                    if (chartRef.current) chartRef.current.timeScale().fitContent();
                }, 50);
                hasFittedRef.current = true;
            }
        }

    }, [ohlcData, smcData, symbol, ohlcRev, resetKey]);

    // ── Separate effect: OI Walls + Liquidity Pockets (lightweight, doesn't clear SMC lines) ──
    useEffect(() => {
        if (!chartRef.current || !seriesRef.current) return;
        const candleSeries = seriesRef.current;

        // Clean up old OI wall lines only
        if (oiLinesRef.current.length > 0) {
            oiLinesRef.current.forEach(line => {
                try { candleSeries.removePriceLine(line); } catch(e){ console.warn("OI line removal error:", e) }
            });
            oiLinesRef.current = [];
        }

        const cw = oiWallData.call_walls || [];
        const pw = oiWallData.put_walls || [];
        const lp = oiWallData.liquidity_pockets || [];
        const spotPrice = ohlcData.length > 0 ? parseFloat(ohlcData[ohlcData.length - 1].close) : 0;

        const addOiLine = (opts) => {
            try {
                const line = candleSeries.createPriceLine(opts);
                if (line) oiLinesRef.current.push(line);
            } catch(e) { console.warn("OI line creation error:", e) }
        };

        cw.forEach(w => {
            const strike = parseFloat(w.strike);
            if (isNaN(strike)) return;
            const isAboveSpot = spotPrice > 0 && strike > spotPrice;
            addOiLine({
                price: strike,
                color: isAboveSpot ? CALL_WALL_LINE : 'rgba(221, 107, 32, 0.3)',
                lineWidth: isAboveSpot ? 2 : 1, lineStyle: 2,
                axisLabelVisible: isAboveSpot,
                // Canvas colours must be concrete — CSS variables do not resolve
                // in createPriceLine (see PW below).
                axisLabelColor: CALL_WALL_LABEL,
                axisLabelTextColor: '#FFFFFF',
                title: isAboveSpot ? `CW ${strike.toFixed(0)} (${(w.oi / 100000).toFixed(0)}L)` : '',
            });
        });

        pw.forEach(w => {
            const strike = parseFloat(w.strike);
            if (isNaN(strike)) return;
            const isBelowSpot = spotPrice > 0 && strike < spotPrice;
            addOiLine({
                price: strike,
                // 2026-11-03: this was 'var(--color-accent)'. createPriceLine is
                // a canvas API, so an unresolved var() is an invalid colour and
                // lightweight-charts fell back to its default light blue — the
                // PW label came out as near-white text on pale blue. Concrete
                // hex + explicit label colours keep it readable.
                color: isBelowSpot ? PUT_WALL_LINE : 'rgba(59, 130, 246, 0.3)',
                lineWidth: isBelowSpot ? 2 : 1, lineStyle: 2,
                axisLabelVisible: isBelowSpot,
                axisLabelColor: PUT_WALL_LABEL,
                axisLabelTextColor: '#FFFFFF',
                title: isBelowSpot ? `PW ${strike.toFixed(0)} (${(w.oi / 100000).toFixed(0)}L)` : '',
            });
        });

        lp.forEach(strikeVal => {
            const s = parseFloat(strikeVal);
            if (isNaN(s)) return;
            addOiLine({
                price: s, color: 'rgba(201, 180, 115, 0.5)',
                lineWidth: 1, lineStyle: 4,
                axisLabelVisible: true,
                axisLabelColor: '#8A6D1F',
                axisLabelTextColor: '#FFFFFF',
                title: `LP ${s.toFixed(0)}`,
            });
        });
    }, [oiWallData]);

    return (
        <div className="options-chart-wrapper" style={{ 
            marginTop: '20px', 
            background: 'var(--panel-bg, #131313)',
            border: '1px solid var(--border-color, #30363d)',
            borderRadius: '12px',
            padding: '1.5rem',
            boxShadow: '0 8px 24px rgba(0,0,0,0.3)',
            minHeight: '480px'
        }}>
            <h2 style={{ margin: '0 0 1.5rem 0', display: 'flex', alignItems: 'center', gap: '10px' }}>
                <LineChart size={18} color="var(--neon-buy)" />
                <span style={{ color: 'var(--color-text-primary)' }}>{symbol}</span> 
                <span style={{ fontSize: 'var(--type-sm)', color: 'var(--text-muted, #8b949e)', fontWeight: 'normal' }}>{title}</span>
            </h2>
            
            <div style={{ position: 'relative', width: '100%', height: '400px', background: '#161b22', borderRadius: '8px', overflow: 'hidden' }}>
                <div ref={chartContainerRef} style={{ width: '100%', height: '100%' }} />
                
                {(loading || !ohlcData || ohlcData.length < 5) && (
                    <div style={{
                        position: 'absolute', top: 0, left: 0, width: '100%', height: '100%',
                        display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center',
                        background: 'rgba(22, 27, 34, 0.9)', zIndex: 10, gap: '0.6rem', padding: '2rem'
                    }}>
                        {loading ? (
                            <>
                                <div className="chart-spinner" />
                                <span style={{ color: '#8b949e', fontSize: 'var(--type-body)', marginTop: '0.3rem' }}>
                                    Switching to {loadingSymbol}...
                                </span>
                            </>
                        ) : (
                            <>
                                <div className="skeleton" style={{ width: '90%', height: '1px', opacity: 0.3 }} />
                                <div className="skeleton" style={{ width: '90%', height: '1px', opacity: 0.3 }} />
                                <div className="skeleton" style={{ width: '90%', height: '1px', opacity: 0.3 }} />
                                <div className="skeleton" style={{ width: '90%', height: '1px', opacity: 0.3 }} />
                                <div style={{ marginTop: '1rem', display: 'flex', gap: '0.4rem', flexDirection: 'column', alignItems: 'center' }}>
                                    <div className="skeleton" style={{ width: '60px', height: '12px', borderRadius: '2px' }} />
                                    <div className="skeleton" style={{ width: '100px', height: '8px', borderRadius: '2px', marginTop: '0.3rem' }} />
                                </div>
                            </>
                        )}
                    </div>
                )}
            </div>
        </div>
    );
};
