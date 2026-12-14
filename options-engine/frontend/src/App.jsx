import React, { lazy, Suspense, useRef, useState } from 'react'
const { useEffect } = React
import { BrowserRouter, Link, useLocation, Routes, Route } from 'react-router-dom'
import { GlobalMarketHeader } from './features/market-context/GlobalMarketHeader'
import MarketTickerStrip from './features/market-context/MarketTickerStrip'
import MarketStatusNotice from './features/market-context/MarketStatusNotice'
import FlowStrip from './features/market-context/FlowStrip'
import CoherenceStrip from './features/market-context/CoherenceStrip'
import PCRStrip from './features/market-context/PCRStrip'
import StructuralIntelligencePanel from './features/microstructure/StructuralIntelligencePanel'
import StructureEnginePanel from './features/microstructure/StructureEnginePanel'
import ModelStatePanel from './features/model-state/ModelStatePanel'
import ConvexityMatrixPanel from './features/convexity/ConvexityMatrixPanel'
import BottomGrid from './features/volatility/BottomGrid'
import EIFEPanel from './features/eife/EIFEPanel'
import PaperTradingPanel from './features/paper-trading/PaperTradingPanel'
import AnalyticsDashboard from './features/analytics/AnalyticsDashboard'
import AnalyticsTopBar from './features/analytics/AnalyticsTopBar'
import { SECTIONS } from './features/analytics/AnalyticsNavRail'
import useMarketStore from './stores/marketStore'
import useSignalStore from './stores/signalStore'
import useAnalyticsStore from './stores/analyticsStore'
import useUIStore from './stores/uiStore'
import useAuthStore from './stores/authStore'
import usePaperTradingStore from './stores/paperTradingStore'
import Sidebar from './layouts/Sidebar'
import MainPanel from './layouts/MainPanel'
import ArchivePanel from './layouts/ArchivePanel'
import {
    fetchStatus, fetchSignals, fetchOptionChain,
    fetchGlobalMarkets, fetchInstruments,
    fetchArchive, fetchAlphaMetrics, fetchFullHistory,
    createPriceStream,
} from './services'
import AuthGuard from './components/ui/AuthGuard'
import LoginPage from './pages/auth/LoginPage'
import SignupPage from './pages/auth/SignupPage'
import VerifyEmailPage from './pages/auth/VerifyEmailPage'
import ForgotPasswordPage from './pages/auth/ForgotPasswordPage'
import ResetPasswordPage from './pages/auth/ResetPasswordPage'

const Archive = lazy(() => import('./pages/Archive'))

function AppContent() {
    const location = useLocation()
    const isArchive = location.pathname === '/archive'
    const isAnalytics = location.pathname.startsWith('/analytics')

    // SH-06: the tab title now says which view you are on. It was the static
    // "LEVERAGE | Options Analytics" for every route, so six open tabs were
    // indistinguishable and a screen reader got no route context on navigation.
    useEffect(() => {
        const slug = isAnalytics
            ? location.pathname.replace('/analytics/', '').replace(/\/$/, '') || 'dealer-intelligence'
            : null
        const section = slug ? SECTIONS.find(s => s.slug === slug) : null
        if (section) document.title = `${section.label} · LEVERAGE Options`
        else if (isArchive) document.title = 'Archive · LEVERAGE Options'
        else document.title = 'LEVERAGE | Options Analytics'
    }, [location.pathname, isAnalytics, isArchive])

    const status = useMarketStore()
    const signals = useSignalStore()
    const ui = useUIStore()
    const instruments = status.instruments
    const dbHistory = signals.history
    const activeTab = ui.activeTab
    const sseConnected = ui.sseConnected
    const lastUpdate = ui.lastUpdate
    const archiveLoading = ui.archiveLoading

    // Fix 2b: per-symbol last-seen SSE seq for out-of-order event rejection
    const lastSseSeqRef = useRef({})
    // Track SSE connection ID to reset seq when a new server connection is established
    const lastSseConnIdRef = useRef(null)
    // 2026-11-03: SMC etag echoed to /api/signals so unchanged SMC blocks
    // are omitted instead of re-sent every 3 s.
    const smcEtagRef = useRef(null)
    // 2026-11-03: after a server restart the SSE reconnects; the chart used to
    // keep a stale view (only the last few bars). On reconnect we re-bootstrap
    // the history immediately and force a clean redraw.
    const historyLoaderRef = useRef(null)
    const sseWasConnectedRef = useRef(false)
    const [chartResetKey, setChartResetKey] = useState(0)
    // 2026-11-03: (strike|type) ↔ token index, rebuilt only when the chain array
    // identity changes. Lets the SSE premium deltas find the displayed strikes.
    const tokenIndexRef = useRef({ src: null, byStrikeType: new Map(), byToken: new Map() })
    const chainIndex = (greeks) => {
        if (!greeks || !greeks.length) return tokenIndexRef.current
        if (tokenIndexRef.current.src !== greeks) {
            const byStrikeType = new Map()
            const byToken = new Map()
            for (const row of greeks) {
                const key = `${Number(row.strikePrice)}|${row.optionType}`
                const tok = String(row.token)
                byStrikeType.set(key, tok)
                byToken.set(tok, key)
            }
            tokenIndexRef.current = { src: greeks, byStrikeType, byToken }
        }
        return tokenIndexRef.current
    }

    // Fix 3: Buffer rapid burst ticks in the frontend using refs
    const pendingPriceRef = useRef(null)
    const pendingCandlesRef = useRef([])

    const updateMarket = useMarketStore(s => s.update)
    const updateSignals = useSignalStore(s => s.update)
    const mergeIndexOhlc = useSignalStore(s => s.mergeIndexOhlc)
    const setStateDirect = useSignalStore.setState
    const setGreeks = useMarketStore(s => s.setGreeks)
    const setGlobalMarkets = useMarketStore(s => s.setGlobalMarkets)
    const setInstruments = useMarketStore(s => s.setInstruments)
    const setSseConnected = useUIStore(s => s.setSseConnected)
    const setArchiveLoading = useUIStore(s => s.setArchiveLoading)
    const setLastUpdate = useUIStore(s => s.setLastUpdate)
    const setLoadingData = useUIStore(s => s.setLoadingData)
    const setActiveTab = useUIStore(s => s.setActiveTab)
    const setSelectedOption = useUIStore(s => s.setSelectedOption)
    const userSymbol = useMarketStore(s => s.symbol)

    // Fix 3: requestAnimationFrame tick loop to batch/throttle state updates
    useEffect(() => {
        let animationFrameId

        const flushUpdates = () => {
            try {
                let candlesToUpdate = []
                if (pendingCandlesRef.current.length > 0) {
                    candlesToUpdate = pendingCandlesRef.current
                    pendingCandlesRef.current = []
                }

                // Apply candle updates if present, grouped by candle time
                if (candlesToUpdate.length > 0) {
                    const candlesByTime = {}
                    for (const c of candlesToUpdate) {
                        candlesByTime[c.time] = c
                    }
                    const sortedTimes = Object.keys(candlesByTime).sort((a, b) => new Date(a) - new Date(b))
                    for (const t of sortedTimes) {
                        mergeIndexOhlc([candlesByTime[t]])
                    }
                }
            } catch (e) {
                console.error('[RAF-CRASH] flushUpdates error — candle updates STOPPED:', e)
            }

            animationFrameId = requestAnimationFrame(flushUpdates)
        }

        animationFrameId = requestAnimationFrame(flushUpdates)

        return () => {
            if (animationFrameId) {
                cancelAnimationFrame(animationFrameId)
            }
        }
    }, [mergeIndexOhlc])

    useEffect(() => {
        setActiveTab(isArchive ? 'history' : 'live')
    }, [isArchive, setActiveTab])

    // Full index history bootstrap + periodic refresh (60s) for corrected closed candles
    useEffect(() => {
        const load = async () => {
            try {
                const data = await fetchFullHistory(userSymbol)
                if (Array.isArray(data) && data.length > 0) mergeIndexOhlc(data)
            } catch (e) { console.error("Full history fetch error:", e) }
        }
        load()
        historyLoaderRef.current = load
        const interval = setInterval(load, 60000)
        return () => {
            clearInterval(interval)
            historyLoaderRef.current = null
        }
    }, [mergeIndexOhlc, userSymbol])

    // FAKE PRICE GENERATOR TEST (Step 9 of isolation diagnostics)
    // Disconnects active streams and generates synthetic NIFTY index updates every 1s when ?test_render=true is in URL.
    useEffect(() => {
        const urlParams = new URLSearchParams(window.location.search);
        if (urlParams.get('test_render') === 'true') {
            console.log('🔴 [TEST] Starting Fake Price Generator (Step 9)...');
            const id = setInterval(() => {
                const fakePrice = 23450 + (Math.random() - 0.5) * 20;
                console.log('🔴 [TEST] Fake price generated:', fakePrice);
                updateMarket({ nifty: fakePrice });

                // Generate a simulated candle row
                const fakeTime = new Date().toISOString();
                const fakeCandle = {
                    time: fakeTime,
                    open: 23450,
                    high: 23470,
                    low: 23430,
                    close: fakePrice,
                    volume: Math.floor(Math.random() * 500)
                };
                mergeIndexOhlc([fakeCandle]);
            }, 1000);
            return () => clearInterval(id);
        }
    }, [updateMarket, mergeIndexOhlc]);

    // SSE: Real-time price from EventSource + candle updates
    useEffect(() => {
        const urlParams = new URLSearchParams(window.location.search);
        if (urlParams.get('test_render') === 'true') {
            console.log('🔴 [TEST] Skipping real SSE connection since test_render is active');
            return;
        }

        console.log('[TRACE:F1] SSE effect MOUNT — userSymbol:', userSymbol)
        setSseConnected(false)
        const cleanup = createPriceStream(
            (price, symbol, trace_id) => {
                if (trace_id) {
                    console.log('[App] FRONT_RECV trace_id:', trace_id, 'price:', price)
                }
                console.log('[TRACE:F1] SSE onPrice CALLED — price:', price, 'symbol:', symbol, 'userSymbol:', userSymbol)
                // Bug #1 guard fix: case-insensitive comparison so 'NIFTY' === 'nifty'
                // The server now correctly scopes the stream by symbol (via ?symbol= param),
                // but we still guard here to reject any stale/misrouted messages.
                if (symbol?.toUpperCase() === userSymbol?.toUpperCase()) {
                    // Price goes DIRECTLY to store, NOT through rAF queue.
                    // The rAF flush loop is a single point of failure: if it crashes
                    // or deps become unstable, all deferred updates die.
                    // Direct updateMarket keeps price responsive regardless.
                    updateMarket({ nifty: price, lastTickAt: Date.now() })
                } else {
                    console.warn('[PRICE-DROPPED] symbol mismatch — symbol:', symbol, 'userSymbol:', userSymbol, 'price:', price)
                }
            },
            (connected) => {
                console.log('[TRACE:F2] SSE onStatus CALLED — connected:', connected)
                setSseConnected(connected)
                // 2026-11-03: also re-bootstrap on a plain reconnect (status
                // flips false → true) — the chart must not keep a stale view.
                if (connected && sseWasConnectedRef.current === false) {
                    setChartResetKey(k => k + 1)
                    setTimeout(() => { historyLoaderRef.current && historyLoaderRef.current() }, 0)
                    setTimeout(() => { historyLoaderRef.current && historyLoaderRef.current() }, 5000)
                }
                sseWasConnectedRef.current = connected
                // Reset seq on BOTH connect and disconnect.
                // On connect: seq starts fresh from 0 on the new SSE connection.
                // On disconnect: prevents stale high-seq from blocking events when
                // the server restarts and seq resets to 0 on the new connection.
                lastSseSeqRef.current = {}
            },
            (candle, symbol, trace_id, seq, is_heartbeat, conn_id) => {
                if (trace_id) {
                    console.log('[App] FRONT_RECV_CANDLE trace_id:', trace_id, 'time:', candle?.time, 'seq:', seq, 'is_heartbeat:', is_heartbeat)
                }
                console.log('[TRACE:F11] SSE onCandle CALLED — symbol:', symbol, 'userSymbol:', userSymbol, 'close:', candle?.close, 'time:', candle?.time, 'seq:', seq, 'is_heartbeat:', is_heartbeat)
                if (symbol?.toUpperCase() !== userSymbol?.toUpperCase()) return

                // Reset seq guard when a new SSE server session is detected (conn_id changed).
                // This prevents stale high-seq from blocking all events after server restart.
                if (conn_id && conn_id !== lastSseConnIdRef.current) {
                    console.log('[SSE-NEW-CONN] conn_id changed:', lastSseConnIdRef.current, '->', conn_id, '- resetting seq guard')
                    lastSseSeqRef.current = {}
                    lastSseConnIdRef.current = conn_id
                    // 2026-11-03: a new SSE session means the server (re)started.
                    // Re-bootstrap the chart right away (the server may still be
                    // booting, so retry a few times) and force a clean redraw.
                    setChartResetKey(k => k + 1)
                    for (const _delay of [0, 3000, 8000, 15000]) {
                        setTimeout(() => { historyLoaderRef.current && historyLoaderRef.current() }, _delay)
                    }
                }

                // Fix 2b: drop out-of-order / late SSE events using per-symbol seq.
                // When the SSE event for an older tick arrives AFTER a newer tick
                // has already been applied to the chart, applying it would cause
                // the chart close to flicker between old and new values.
                // Heartbeats carry the same last seq, so they bypass this guard.
                if (!is_heartbeat && seq !== undefined && seq !== null) {
                    const lastSeq = lastSseSeqRef.current[symbol] || 0
                    if (seq <= lastSeq) {
                        console.log(`[SSE-STALE-DROPPED] symbol=${symbol} seq=${seq} <= lastSeq=${lastSeq} trace_id=${trace_id}`)
                        return
                    }
                    lastSseSeqRef.current[symbol] = seq
                }

                pendingCandlesRef.current.push(candle)
            },
            userSymbol,
            (data) => {
                // Paper-order-close push (2026-07-09) — instant client-side update
                // instead of waiting up to 5s for the next positions poll.
                console.log('[TRACE:F12] SSE onOrderClosed CALLED —', data)
                const { removePosition, updateOrderInBook } = usePaperTradingStore.getState()
                removePosition(data.order_id)
                updateOrderInBook(data.order_id, {
                    status: 'complete',
                    exit_price: data.exit_price,
                    exit_reason: data.exit_reason,
                    pnl: data.pnl,
                    pnl_pct: data.pnl_pct,
                    closed_at: data.closed_at,
                })
            },
            (updates) => {
                // 2026-11-03: whole-chain premium deltas over SSE ([[token, ltp,
                // oi], ...]). This is what makes option premiums tick-live in the
                // UI instead of refreshing on the 3s /api/option_chain poll.
                const market = useMarketStore.getState()
                market.patchGreeksLtp(updates)
                // The analytics Option Chain page has its own store + 20s poll;
                // patch it too so the table moves with the market.
                useAnalyticsStore.getState().patchChainLtp(updates)

                // Model State premium tile + Tuesday decay table: patch the
                // exact strikes they display, using this same tick. One map +
                // one store write per frame.
                const greeks = market.greeks
                if (!greeks || !greeks.length) return
                const idx = chainIndex(greeks)
                const ltpByStrikeType = new Map()
                for (const u of updates) {
                    const key = idx.byToken.get(String(u[0]))
                    if (key) ltpByStrikeType.set(key, u[1])
                }
                if (!ltpByStrikeType.size) return

                const sigState = useSignalStore.getState()
                const top = sigState.latest && sigState.latest.top_opportunity
                if (top && top.strike) {
                    const ltp = ltpByStrikeType.get(`${Number(top.strike)}|${top.type}`)
                    if (ltp) {
                        sigState.patchLivePremium(ltp)
                        market.patchLivePremium(ltp)
                    }
                }
                market.patchDecayPremiums(ltpByStrikeType)
            },
        )
        return () => {
            console.log('[TRACE:F1] SSE effect CLEANUP')
            cleanup()
            setSseConnected(false)
        }
    }, [updateMarket, setSseConnected, mergeIndexOhlc, userSymbol])

    // 60s timer for instruments
    useEffect(() => {
        const fetchInstrumentsData = async () => {
            try {
                const data = await fetchInstruments()
                if (data && !data.status) setInstruments(data)
            } catch (e) { console.warn("Instruments fetch failed:", e) }
        }
        fetchInstrumentsData()
        const interval = setInterval(fetchInstrumentsData, 60000)
        return () => clearInterval(interval)
    }, [setInstruments])

    // 60s timer for global markets
    useEffect(() => {
        const fetchGlobal = async () => {
            try {
                const data = await fetchGlobalMarkets()
                if (data && !data.error) {
                    const prev = useMarketStore.getState().globalMarkets
                    if (data.sp500 !== prev.sp500 || data.nasdaq !== prev.nasdaq || data.dowjones !== prev.dowjones || data.brent_crude !== prev.brent_crude) {
                        setGlobalMarkets(data)
                    }
                }
            } catch (e) { console.warn("Global markets fetch failed:", e) }
        }
        fetchGlobal()
        const interval = setInterval(fetchGlobal, 60000)
        return () => clearInterval(interval)
    }, [setGlobalMarkets])

    // Auto-dismiss loading when candle data arrives after a symbol switch.
    // Fallback: dismiss after 8 s even if the server cache is cold.
    useEffect(() => {
        if (signals.index_ohlc.length > 20) {
            setLoadingData(false);
            return;
        }
        if (ui.isLoadingData) {
            const fallback = setTimeout(() => setLoadingData(false), 8000);
            return () => clearTimeout(fallback);
        }
    }, [signals.index_ohlc.length, setLoadingData, ui.isLoadingData]);

    // Main 1s/5s poll: status, signals, option_chain
    // userSymbol in deps ensures old interval + in-flight requests are torn
    // down on symbol switch, and fetchData() fires immediately (no 1s gap).
    // getAuthHeaders() reads the live symbol from zustand on every call.
    // ac.signal.aborted guards after every await prevent stale responses that
    // resolved just before the AbortController was aborted from applying.
    useEffect(() => {
        const ac = new AbortController()
        const fetchData = async () => {
            try {
                const statusRes = await fetchStatus({ signal: ac.signal })
                if (ac.signal.aborted) return;
                if (statusRes) {
                    const { nifty: n, nifty_ltp: nl, ...rest } = statusRes
                    updateMarket({ ...rest, nifty: n, nifty_ltp: nl })
                }

                const [signalRes, greeksRes] = await Promise.all([
                    fetchSignals({ signal: ac.signal, smcEtag: smcEtagRef.current }),
                    fetchOptionChain({ signal: ac.signal })
                ])
                if (ac.signal.aborted) return;

                if (signalRes?.greeks_status) {
                    updateMarket({ greeks_status: signalRes.greeks_status })
                }

                if (signalRes && !signalRes.status) {
                    // 2026-11-03 (P3): when the SMC blocks are unchanged the
                    // server omits them; keep the ones we already hold.
                    if (signalRes.smc_etag) smcEtagRef.current = signalRes.smc_etag
                    const {
                        index_ohlc, history: _archive,
                        smc_etag: _smcEtag, smc_unchanged: _smcUnchanged,
                        ...restSignals
                    } = signalRes
                    updateSignals(restSignals)
                    // NOTE: index_ohlc from REST is intentionally NOT merged here.
                    // SSE is the sole source of real-time candle updates (via mergeIndexOhlc([candle])).
                    // Backend _fetch_index_data corrects closed candles via REST API merge
                    // every 30s; those changes reach the chart through the periodic
                    // full_index_history refresh instead.
                }
                if (Array.isArray(greeksRes)) setGreeks(greeksRes)

                setLastUpdate()

                fetchAlphaMetrics({ signal: ac.signal }).then(data => {
                    if (ac.signal.aborted) return;
                    if (Array.isArray(data)) updateSignals({ alphaMetrics: data })
                }).catch(e => { if (e.name !== 'AbortError') console.warn("Alpha metrics fetch failed:", e) })
            } catch (e) {
                if (e.name === 'AbortError') return;
                console.error("Fetch error:", e)
            }
        }

        fetchData()
        const interval = setInterval(fetchData, activeTab === 'history' ? 5000 : 3000)
        return () => {
            clearInterval(interval)
            ac.abort()
        }
    }, [activeTab, updateMarket, updateSignals, mergeIndexOhlc, setGreeks, setArchiveLoading, setLastUpdate, userSymbol])

    // Archive — standalone 30s poll (decoupled from main 3s loop to prevent flicker)
    useEffect(() => {
        const ac = new AbortController()
        const fetchArchiveData = async () => {
            try {
                const data = await fetchArchive({ signal: ac.signal })
                if (ac.signal.aborted) return;
                if (Array.isArray(data)) updateSignals({ history: data })
            } catch (e) {
                if (e.name !== 'AbortError') console.warn("Archive fetch failed:", e)
            } finally {
                setArchiveLoading(false)
            }
        }
        fetchArchiveData()
        const interval = setInterval(fetchArchiveData, 30000)
        return () => { clearInterval(interval); ac.abort() }
    }, [updateSignals, setArchiveLoading])

    const handleSymbolChange = (e) => {
        const newSymbol = e.target.value
        if (newSymbol === userSymbol) return;
        setLoadingData(true)
        setStateDirect({ index_ohlc: [] })
        updateMarket({ nifty: 0, regime: 'LOADING', active_expiry: '--' })
        // Clear ALL signal-store fields that are symbol-specific so every panel
        // shows blank/loading state until the main poll delivers fresh data.
        updateSignals({
            latest: {}, history: [], options_smc: {},
            index_smc: {}, global_smc: {}
        })
        setGreeks([])
        setSelectedOption(null)
        useMarketStore.getState().setSymbol(newSymbol)
        // Immediately fetch instruments so the expiry dropdown and
        // ConvexityMatrixPanel update without waiting for the 60s timer.
        fetchInstruments().then(data => {
            if (data && !data.status) setInstruments(data)
        }).catch(() => {})
        // The main poll effect re-runs because userSymbol changed → cleanup
        // cancels stale requests → fetchData() fires immediately with new symbol.
    }

    return (
        <>
            {/* RS-04: first tab stop on every page, so a keyboard user can jump
                past the header and nav strip straight to the content. */}
            <a href="#main-content" className="skip-link">Skip to content</a>
            <div className="page page--analytical">
            <GlobalMarketHeader onSymbolChange={handleSymbolChange} />

            <div style={{ margin: '0.6rem 0' }}>
                <AnalyticsTopBar />
            </div>

            {/* SH-01: a real <main> landmark. Everything below used to sit in a
                bare <div class="dashboard-container">, so assistive tech had no
                "main content" region at all. */}
            <main id="main-content">
            {isAnalytics && (
                <div style={{ marginTop: '0.6rem' }}>
                    <AnalyticsDashboard />
                </div>
            )}

            {!isAnalytics && (
            <>

            {/* SH-07: `/archive` used to render the ENTIRE live dashboard behind the
                archive panel — the archive was simply un-hidden underneath it, so the
                route showed every strip, the three-column grid, the convexity matrix
                and the opportunity map underneath a second copy of the shell. The
                archive is its own view: the live dashboard now renders only when it
                is actually the current route. */}
            {!isArchive && (
            <>
            {/* S6: say "market closed" once instead of leaving 39 em-dashes to
                speak for themselves. Renders nothing while the market is open. */}
            <MarketStatusNotice />

            <div style={{ marginBottom: '0.4rem' }}>
                <MarketTickerStrip />
            </div>

            <div style={{ marginBottom: '0.4rem' }}>
                <FlowStrip />
            </div>

            <div style={{ marginBottom: '0.6rem' }}>
                <CoherenceStrip />
            </div>

            <div style={{ marginBottom: '0.6rem' }}>
                <PCRStrip />
            </div>

            <div className="dash-grid">
                <Sidebar>
                    <StructuralIntelligencePanel />
                </Sidebar>
                <MainPanel>
                    <div style={{ display: 'flex', flexDirection: 'column', minHeight: '550px' }}>
                    <div style={{ flex: '1 1 auto', minHeight: 0 }}>
                        <StructureEnginePanel chartResetKey={chartResetKey} />
                    </div>
                    {(() => {
                        const ms = status?.market_story || {}
                        const hasRange = ms.today_low > 0 && ms.today_high > 0
                        const pct = ms.price_change_pct || 0
                        const ipp = ms.intraday_position_pct ?? 50
                        const bc = (ms.buyer_conviction || '').toUpperCase()
                        const convWidth = bc === 'VERY_STRONG' ? 100 : bc === 'STRONG' ? 80 : bc === 'BUILDING' ? 65 : bc === 'MODERATE' ? 50 : bc === 'FORMING' ? 35 : bc === 'WEAK' ? 20 : bc ? 50 : 0
                        if (!hasRange && !bc) return null
                        return (
                            <div style={{
                                display: 'flex', alignItems: 'center',
                                padding: '0.45rem 0.75rem', borderTop: '1px solid rgba(255,255,255,0.04)',
                                background: 'rgba(255,255,255,0.01)'
                            }}>
                                <div style={{ flex: '1 1 50%', minWidth: 0 }}>
                                    <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', marginBottom: '3px' }}>
                                        <span style={{
                                            fontSize: 'var(--type-micro)', color: 'var(--text-muted)', fontWeight: 500,
                                            letterSpacing: '0.08em', textTransform: 'uppercase'
                                        }}>Day's Range</span>
                                        {hasRange && (
                                            <span style={{ fontFamily: 'var(--font-mono)', fontSize: 'var(--type-body)', fontWeight: 700, color: '#E2E8F0' }}>
                                                {ms.today_low.toLocaleString('en-IN', { maximumFractionDigits: 0 })}
                                                <span style={{ color: 'var(--text-muted)', margin: '0 0.15rem' }}>–</span>
                                                {ms.today_high.toLocaleString('en-IN', { maximumFractionDigits: 0 })}
                                            </span>
                                        )}
                                        {ms.current_price > 0 && (
                                            <span style={{ fontFamily: 'var(--font-mono)', fontSize: 'var(--type-micro)', fontWeight: 500, color: pct >= 0 ? 'var(--signal-bullish)' : 'var(--signal-bearish)' }}>
                                                {pct >= 0 ? '+' : ''}{pct.toFixed(2)}%
                                            </span>
                                        )}
                                    </div>
                                    {hasRange && (
                                        <div style={{ height: '2px', background: 'rgba(74, 127, 179, 0.08)', borderRadius: '2px', position: 'relative' }}>
                                            <div style={{ height: '100%', width: `${Math.min(100, Math.max(0, ipp))}%`, background: 'var(--color-accent)', borderRadius: '2px', transition: 'width 0.3s' }} />
                                            <div style={{ position: 'absolute', top: '-2px', left: `${Math.min(100, Math.max(0, ipp))}%`, width: '6px', height: '6px', borderRadius: '50%', background: 'var(--color-accent)', marginLeft: '-3px', boxShadow: '0 0 4px rgba(74,127,179,0.4)' }} />
                                        </div>
                                    )}
                                </div>
                                {bc && (
                                    <>
                                        <div style={{ width: '1px', height: '24px', background: 'rgba(255,255,255,0.06)', margin: '0 0.75rem', flexShrink: 0 }} />
                                        <div style={{ flex: '1 1 50%', minWidth: 0 }}>
                                            <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', marginBottom: '3px' }}>
                                                <span style={{
                                                    fontSize: 'var(--type-micro)', color: 'var(--text-muted)', fontWeight: 500,
                                                    letterSpacing: '0.08em', textTransform: 'uppercase', whiteSpace: 'nowrap'
                                                }}>Institutional Conviction</span>
                                                <span style={{ fontFamily: 'var(--font-mono)', fontSize: 'var(--type-micro)', fontWeight: 600, color: 'var(--color-accent-blue)' }}>{bc}</span>
                                            </div>
                                            <div style={{ height: '3px', background: 'rgba(74, 127, 179, 0.08)', borderRadius: '2px', overflow: 'hidden' }}>
                                                <div style={{ height: '100%', width: `${convWidth}%`, background: 'var(--color-accent)', borderRadius: '2px', transition: 'width 0.3s' }} />
                                            </div>
                                        </div>
                                    </>
                                )}
                            </div>
                        )
                    })()}
                </div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: '0.4rem' }}>
                    <ModelStatePanel />
                </div>
            </MainPanel>
            </div>
            <div style={{ marginBottom: '0.6rem', marginTop: '0.6rem' }}>
                <EIFEPanel />
            </div>

            <div style={{ marginBottom: '0.6rem' }}>
                <PaperTradingPanel />
            </div>

            <div className="tab-strip" style={{ marginTop: '0.6rem', marginBottom: '0.4rem' }}>
                <Link to="/" className={`tab-strip-item${!isArchive ? ' active' : ''}`} style={{ textDecoration: 'none', color: 'inherit' }}>
                    <span style={{ color: sseConnected ? 'var(--color-accent)' : '#DD6B20' }}>●</span> {sseConnected ? 'streaming' : 'offline'}
                </Link>
                {!sseConnected && <span style={{ color: '#DD6B20', fontSize: 'var(--type-micro)', marginLeft: '0.3rem' }}>disconnected</span>}
                {Date.now() - lastUpdate > 30000 && sseConnected && (
                    <span className="stale-indicator" style={{ marginLeft: '0.5rem' }}>
                        <span className="stale-dot" /> stale data
                    </span>
                )}
                <span className="divider-v" aria-hidden="true" />
                <Link
                    to="/archive"
                    className={`tab-strip-item clickable${isArchive ? ' active' : ''}`}
                    style={{ textDecoration: 'none', color: 'inherit' }}
                >
                    archive
                </Link>
                <span className="divider-v" aria-hidden="true" />
                <Link
                    to="/analytics/dealer-intelligence"
                    className={`tab-strip-item clickable${isAnalytics ? ' active' : ''}`}
                    style={{ textDecoration: 'none', color: 'inherit' }}
                >
                    analytics
                </Link>
            </div>

            <div style={{ marginBottom: '0.6rem' }}>
                <ConvexityMatrixPanel />
            </div>

            <div style={{ marginBottom: '0.6rem' }}>
                <BottomGrid />
            </div>
            </>
            )}

            {isArchive && (
            <ArchivePanel>
                <div>
                    <Suspense fallback={<div className="glass-panel panel panel--spacious" style={{textAlign: 'center', color: 'var(--text-muted)'}}>Loading archive...</div>}>
                        <Archive dbHistory={dbHistory} archiveLoading={archiveLoading} />
                    </Suspense>
                </div>
            </ArchivePanel>
            )}

            <footer className="page-footer">
                Outputs are generated through statistical, quantitative, and machine-learning frameworks intended for institutional analytical and market intelligence workflows.
                <div style={{ marginTop: '4px', color: 'var(--color-warning)', fontWeight: 500 }}>
                    For Institutional Research &amp; Educational Purposes Only - Not Investment Advice
                </div>
            </footer>
            </>
            )}
            </main>
            </div>
        </>
    )
}

function App() {
  const [ready, setReady] = React.useState(false)
  const authInitialize = useAuthStore(s => s.initialize)

  useEffect(() => {
    authInitialize().finally(() => setReady(true))
  }, [])

  if (!ready) {
    return (
      <div style={{
        display: 'flex', alignItems: 'center', justifyContent: 'center',
        height: '100vh', background: '#0a0a0a', color: 'var(--text-muted)',
        fontFamily: 'var(--font-mono)', fontSize: 'var(--type-body)'
      }}>
        <div style={{ textAlign: 'center' }}>
          <div style={{ marginBottom: '1rem' }}>
            <svg width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="var(--color-accent-blue)" strokeWidth="2">
              <polyline points="23 6 13.5 15.5 8.5 10.5 1 18" />
              <polyline points="17 6 23 6 23 12" />
            </svg>
          </div>
          Loading...
        </div>
      </div>
    )
  }

  return (
    <BrowserRouter>
      <Routes>
        <Route path="/login" element={<LoginPage />} />
        <Route path="/signup" element={<SignupPage />} />
        <Route path="/verify-email" element={<VerifyEmailPage />} />
        <Route path="/forgot-password" element={<ForgotPasswordPage />} />
        <Route path="/reset-password" element={<ResetPasswordPage />} />
        <Route path="*" element={<AuthGuard><AppContent /></AuthGuard>} />
      </Routes>
    </BrowserRouter>
  )
}

export default App
