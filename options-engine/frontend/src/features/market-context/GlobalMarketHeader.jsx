import { useState, useEffect, useRef } from 'react'
import { User, LogOut, Trash2, X, Gift, Check } from 'lucide-react'
import leverageLogo from '../../assets/Leverage_Horizontal_White.svg'
import Dialog from '../../components/ui/Dialog'
import { useNavigate, useLocation } from 'react-router-dom'
import useMarketStore from '../../stores/marketStore'
import useSignalStore from '../../stores/signalStore'
import useAuthStore from '../../stores/authStore'
import useUIStore from '../../stores/uiStore'
import { logout as logoutApi, deleteAccount as deleteAccountApi, redeemBetaCode } from '../../services/authApi'

// SH-02: the product descriptor doubles as the page title on non-analytics
// routes. Styled identically either way, so promoting it to <h1> changes
// semantics only — no visual shift.
const productMarkStyle = {
    margin: 0,
    fontFamily: 'var(--font-heading)',
    fontWeight: 400,
    fontSize: 'var(--type-sm)',
    lineHeight: 1.2,
    letterSpacing: '0.05em',
    color: 'var(--color-text-secondary)',
}

export const GlobalMarketHeader = ({ instruments: _instruments, status: _status, latest: _latest, onSymbolChange }) => {
    const storeStatus = useMarketStore()
    const storeLatest = useSignalStore(s => s.latest)
    const authUser = useAuthStore(s => s.user)
    // marketStore.streaming is a static default that's never actually updated
    // from real connection state -- uiStore.sseConnected is the genuine signal
    // (set from real SSE open/close/error events in App.jsx), same one the
    // other "streaming" indicator elsewhere on the page already uses.
    const sseConnected = useUIStore(s => s.sseConnected)
const lastTickAt = useMarketStore(s => s.lastTickAt)
    const clearAuth = useAuthStore(s => s.clearAuth)
    const navigate = useNavigate()
    const location = useLocation()
    const isAnalyticsRoute = location.pathname.startsWith('/analytics')
    const [dropdownOpen, setDropdownOpen] = useState(false)
    const [showDeleteModal, setShowDeleteModal] = useState(false)
    const [deleteConfirm, setDeleteConfirm] = useState('')
    const [deleting, setDeleting] = useState(false)
    const [deleteError, setDeleteError] = useState('')
    const [showRedeemModal, setShowRedeemModal] = useState(false)
    const [redeemCode, setRedeemCode] = useState('')
    const [redeemLoading, setRedeemLoading] = useState(false)
    const [redeemError, setRedeemError] = useState('')
    const [redeemSuccess, setRedeemSuccess] = useState('')
    const dropdownRef = useRef(null)
    // CP-06: the account button is the stable focus-return target for the
    // delete-account dialog (the menu item that opens it unmounts with the menu).
    const accountBtnRef = useRef(null)
    const instruments = _instruments?.symbol ? _instruments : storeStatus.instruments
    const status = _status?.nifty !== undefined ? _status : storeStatus
    const latest = _latest?.total_score ? _latest : storeLatest

    useEffect(() => {
        const handleClickOutside = (e) => {
            if (dropdownRef.current && !dropdownRef.current.contains(e.target)) {
                setDropdownOpen(false)
            }
        }
        if (dropdownOpen) {
            document.addEventListener('mousedown', handleClickOutside)
        }
        return () => document.removeEventListener('mousedown', handleClickOutside)
    }, [dropdownOpen])

    const handleLogout = async () => {
        try {
            await logoutApi()
        } catch (e) { /* ignore */ }
        clearAuth()
        navigate('/login')
    }

    const handleRedeemCode = async () => {
        if (!redeemCode.trim()) return
        setRedeemLoading(true)
        setRedeemError('')
        setRedeemSuccess('')
        try {
            const res = await redeemBetaCode({ code: redeemCode.trim().toUpperCase() })
            setRedeemSuccess(res.message || 'Access granted!')
            setRedeemCode('')
        } catch (err) {
            setRedeemError(err.message || 'Invalid or expired code')
        } finally {
            setRedeemLoading(false)
        }
    }

    const handleDeleteAccount = async () => {
        setDeleting(true)
        setDeleteError('')
        try {
            await deleteAccountApi({ confirm: deleteConfirm })
            clearAuth()
            navigate('/login')
        } catch (err) {
            setDeleteError(err.message)
        } finally {
            setDeleting(false)
        }
    }

    const spot = status?.nifty || instruments?.underlying_price || 0;
    const change = status?.change ?? 0;
    const changePct = status?.change_pct ?? 0;
    const isUp = change >= 0;
    const vix = status?.vix || 0;
    const streaming = sseConnected && lastTickAt > 0 && (Date.now() - lastTickAt) < 15000;
    const marketOpen = status?.market_status !== 'CLOSED';

    return (
        <><div className="global-header" style={{
            display: 'flex',
            alignItems: 'center',
            height: '52px',
            padding: '0 0 12px 0',
            marginBottom: '1.25rem',
            borderBottom: '1px solid var(--color-border)',
            fontFamily: 'var(--font-mono)',
            fontSize: 'var(--type-sm)',
            color: 'var(--color-text-primary)',
            userSelect: 'none',
            position: 'relative',
        }}>
            {/* LEFT CLUSTER: Symbol + Spot + Expiry + IV */}
            <div className="header-left" style={{ flex: 1, minWidth: 0, display: 'flex', alignItems: 'center', gap: '20px' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                    <select
                        aria-label="Underlying symbol"
                        value={storeStatus.symbol || 'NIFTY'}
                        onChange={onSymbolChange}
                        disabled={!instruments?.supported?.length}
                        style={{
                            background: 'transparent',
                            color: 'var(--color-text-primary)',
                            border: 'none',
                            outline: 'none',
                            cursor: 'pointer',
                            fontFamily: 'var(--font-mono)',
                            // D-02: was 25px tall with 15.2px type, out of step with the
                            // 36px field height and the 32px controls beside it.
                            fontSize: 'var(--type-body)',
                            fontWeight: '600',
                            height: 32,
                            padding: '0 4px',
                            borderRadius: 'var(--radius-sm)'
                        }}
                    >
                        {(instruments?.supported?.length ? instruments.supported : ['NIFTY']).map(s => (
                            <option key={s} value={s} style={{ background: 'var(--color-bg-primary)' }}>{s}</option>
                        ))}
                    </select>
                    <span style={{ fontFamily: 'var(--font-mono)', fontSize: '1rem', fontWeight: '500' }}>
                        {spot > 0 ? spot.toLocaleString() : '--'}
                    </span>
                    {change !== 0 && change != null && (
                        <span className="header-change" style={{
                            fontFamily: 'var(--font-mono)',
                            fontSize: 'var(--type-sm)',
                            fontWeight: '500',
                            color: isUp ? 'var(--signal-bullish)' : 'var(--signal-bearish)'
                        }}>
                            {isUp ? '+' : ''}{change.toFixed(1)}
                            {/* Below 640px only the point move survives — the
                                percentage is the wider half and the header has to
                                fit a 390px phone without panning (S1). */}
                            <span className="header-change-pct"> ({isUp ? '+' : ''}{changePct.toFixed(2)}%)</span>
                        </span>
                    )}
                </div>
                <div className="header-meta" style={{ color: 'var(--color-text-secondary)', fontSize: 'var(--type-sm)' }}>
                    <span>EXP {status?.active_expiry || '--'}</span>
                    <span className="divider-v" aria-hidden="true" />
                    <span>IV {vix > 0 ? vix.toFixed(1) : '--'}</span>
                </div>
            </div>

            {/* CENTER: Brand badge — absolutely centered.
                SH-05: below 900px an absolutely-centred lockup collides with the
                symbol cluster, so `.brand-lockup` drops back into normal flow
                (see index.css) and the descriptor is hidden to keep the row legible. */}
            <div className="brand-lockup" style={{
                position: 'absolute', left: '50%', transform: 'translateX(-50%)',
                display: 'flex', alignItems: 'center', height: '100%',
                pointerEvents: 'none',
            }}>
                <div style={{
                    display: 'flex', alignItems: 'center', gap: '14px',
                    userSelect: 'none',
                }}>
                    <img
                        src={leverageLogo}
                        alt="LEVERAGE"
                        style={{ height: '38px', width: 'auto', display: 'block' }}
                    />
                    <span style={{
                        width: '1px', height: '20px',
                        background: 'var(--color-border)',
                    }} />
                    {/* SH-02: on the home dashboard this lockup *is* the page
                        title, so it renders as the single <h1>. On analytics
                        routes the section's PageHeader owns the <h1>, so the same
                        text stays a <span> to keep exactly one heading per page.
                        DS-04: the Outfit family is no longer loaded; the product
                        descriptor uses the heading family. */}
                    {isAnalyticsRoute ? (
                        <span className="brand-descriptor" style={productMarkStyle}>Options Analytics</span>
                    ) : (
                        <h1 className="brand-descriptor" style={productMarkStyle}>Options Analytics</h1>
                    )}
                </div>
            </div>

            {/* RIGHT CLUSTER: Streaming + User */}
            <div className="header-right" style={{ flex: '0 0 auto', display: 'flex', alignItems: 'center', justifyContent: 'flex-end', gap: '14px', fontSize: 'var(--type-label)', color: 'var(--color-text-secondary)' }}>
                {/* RS-04: connection state is announced politely rather than only
                    shown as a coloured dot — "STREAMING" vs "DELAYED" now reaches
                    a screen reader, and the change is spoken once. */}
                <div style={{ display: 'flex', alignItems: 'center', gap: '5px' }} role="status" aria-live="polite">
                    <div aria-hidden="true" style={{
                        width: '6px', height: '6px', borderRadius: '50%',
                        background: streaming ? 'var(--color-accent)' : 'var(--color-warning)',
                    }} />
                    <span>{streaming ? 'STREAMING' : 'DELAYED'}</span>
                </div>
                {!marketOpen && (
                    <span className="header-market-closed" style={{ color: 'var(--color-warning)' }}>Market Closed</span>
                )}
                <div style={{ position: 'relative' }} ref={dropdownRef}>
                    <button
                        ref={accountBtnRef}
                        onClick={() => setDropdownOpen(!dropdownOpen)}
                        aria-label="Account menu"
                        aria-expanded={dropdownOpen}
                        aria-haspopup="menu"
                        style={{
                            background: dropdownOpen ? 'rgba(74,127,179,0.1)' : 'transparent',
                            border: '1px solid var(--color-border)',
                            cursor: 'pointer',
                            color: 'var(--color-text-secondary)',
                            // D-09: was 27px — every other control is 32px.
                            height: 32,
                            padding: '0 8px',
                            display: 'flex',
                            alignItems: 'center',
                            gap: '4px',
                            borderRadius: 'var(--radius-sm)',
                            fontFamily: 'var(--font-body)',
                            fontSize: 'var(--type-label)',
                        }}
                    >
                        <User size={14} />
                        {authUser?.email && (
                            <span className="header-email" style={{ maxWidth: '100px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                                {authUser.email}
                            </span>
                        )}
                    </button>
                    {dropdownOpen && (
                        <div style={{
                            position: 'absolute', right: '0', top: '100%', marginTop: '6px',
                            background: 'var(--color-bg-elevated)',
                            border: '1px solid var(--color-border)',
                            borderRadius: '8px',
                            padding: '0.4rem',
                            minWidth: '180px',
                            zIndex: 1000,
                            boxShadow: '0 8px 24px rgba(0,0,0,0.4)',
                        }}>
                            {authUser?.email && (
                                <div style={{
                                    padding: '0.4rem 0.6rem', fontSize: 'var(--type-label)',
                                    color: 'var(--color-text-secondary)',
                                    borderBottom: '1px solid var(--color-border)',
                                    marginBottom: '0.2rem',
                                }}>
                                    {authUser.email}
                                </div>
                            )}
                            <button onClick={() => { setDropdownOpen(false); setShowRedeemModal(true) }} style={{
                                display: 'flex', alignItems: 'center', gap: '8px',
                                width: '100%', padding: '0.4rem 0.6rem',
                                background: 'none', border: 'none', borderRadius: '6px',
                                cursor: 'pointer', color: 'var(--color-accent-blue)',
                                fontFamily: 'var(--font-body)', fontSize: 'var(--type-sm)',
                            }}
                                onMouseEnter={(e) => e.target.style.background = 'rgba(74,127,179,0.06)'}
                                onMouseLeave={(e) => e.target.style.background = 'none'}
                            >
                                <Gift size={12} /> Redeem Code
                            </button>
                            <button onClick={handleLogout} style={{
                                display: 'flex', alignItems: 'center', gap: '8px',
                                width: '100%', padding: '0.4rem 0.6rem',
                                background: 'none', border: 'none', borderRadius: '6px',
                                cursor: 'pointer', color: 'var(--color-text-secondary)',
                                fontFamily: 'var(--font-body)', fontSize: 'var(--type-sm)',
                            }}
                                onMouseEnter={(e) => e.target.style.background = 'rgba(255,255,255,0.03)'}
                                onMouseLeave={(e) => e.target.style.background = 'none'}
                            >
                                <LogOut size={12} /> Logout
                            </button>
                            <button onClick={() => { setDropdownOpen(false); setShowDeleteModal(true) }} style={{
                                display: 'flex', alignItems: 'center', gap: '8px',
                                width: '100%', padding: '0.4rem 0.6rem',
                                background: 'none', border: 'none', borderRadius: '6px',
                                cursor: 'pointer', color: 'var(--color-negative)',
                                fontFamily: 'var(--font-body)', fontSize: 'var(--type-sm)',
                            }}
                                onMouseEnter={(e) => e.target.style.background = 'rgba(232,145,145,0.08)'}
                                onMouseLeave={(e) => e.target.style.background = 'none'}
                            >
                                <Trash2 size={12} /> Delete Account
                            </button>
                        </div>
                    )}
                </div>
            </div>
        </div>

        <Dialog
            open={showDeleteModal}
            onClose={() => { if (!deleting) { setShowDeleteModal(false); setDeleteConfirm(''); setDeleteError('') } }}
            title="Delete Account"
            closeOnEscape={!deleting}
            closeOnBackdrop={!deleting}
            restoreFocusRef={accountBtnRef}
            panelStyle={{
                width: '420px', maxWidth: 'calc(100vw - 40px)', padding: '1.75rem',
                background: 'var(--color-bg-elevated)', border: '1px solid var(--color-border)',
                borderRadius: 'var(--radius-md)', boxShadow: 'var(--shadow-lg)',
            }}
        >
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '1rem' }}>
                        <h2 style={{
                            fontFamily: 'var(--font-heading)', fontSize: '1rem', fontWeight: 600,
                            color: 'var(--color-negative)', margin: 0,
                        }}>Delete Account</h2>
                        <button onClick={() => { setShowDeleteModal(false); setDeleteConfirm(''); setDeleteError('') }} style={{
                            background: 'none', border: 'none', cursor: 'pointer',
                            color: 'var(--color-text-secondary)', padding: '4px',
                        }}>
                            <X size={16} />
                        </button>
                    </div>
                    <p style={{ fontSize: 'var(--type-sm)', color: 'var(--color-text-secondary)', marginBottom: '1rem', lineHeight: 1.6 }}>
                        This will permanently delete your account and all associated data. This action cannot be undone.
                    </p>
                    {deleteError && (
                        <div style={{
                            background: 'rgba(232,145,145,0.10)', border: '1px solid rgba(232,145,145,0.22)',
                            borderRadius: '8px', padding: '0.5rem 0.7rem', fontSize: 'var(--type-label)',
                            color: 'var(--color-negative)', marginBottom: '0.8rem',
                        }}>{deleteError}</div>
                    )}
                    <label style={{
                        display: 'block', fontSize: 'var(--type-label)', color: 'var(--color-text-secondary)',
                        marginBottom: '0.35rem', textTransform: 'uppercase', letterSpacing: '0.05em',
                    }}>Type <strong style={{ color: 'var(--color-negative)' }}>DELETE</strong> to confirm</label>
                    <input
                        value={deleteConfirm}
                        onChange={(e) => setDeleteConfirm(e.target.value)}
                        placeholder="DELETE"
                        style={{
                            width: '100%', padding: '0.5rem 0.7rem', boxSizing: 'border-box',
                            background: 'rgba(255,255,255,0.03)', border: '1px solid var(--color-border)',
                            borderRadius: '6px', color: 'var(--color-text-primary)', fontSize: 'var(--type-sm)',
                            fontFamily: 'var(--font-mono)', outline: 'none', marginBottom: '1rem',
                        }}
                    />
                    <div style={{ display: 'flex', gap: '0.6rem' }}>
                        <button onClick={() => { setShowDeleteModal(false); setDeleteConfirm(''); setDeleteError('') }} style={{
                            flex: 1, padding: '0.5rem',
                            background: 'transparent', border: '1px solid var(--color-border)',
                            borderRadius: '6px', color: 'var(--color-text-secondary)',
                            cursor: 'pointer', fontFamily: 'var(--font-body)', fontSize: 'var(--type-sm)',
                        }}>Cancel</button>
                        <button
                            onClick={handleDeleteAccount}
                            disabled={deleteConfirm !== 'DELETE' || deleting}
                            style={{
                                flex: 1, padding: '0.5rem',
                                background: deleteConfirm === 'DELETE' && !deleting ? 'var(--color-negative)' : 'rgba(232,145,145,0.30)',
                                border: 'none', borderRadius: '6px',
                                color: deleteConfirm === 'DELETE' && !deleting ? 'var(--bg-color)' : 'var(--text-muted)',
                                cursor: deleteConfirm === 'DELETE' && !deleting ? 'pointer' : 'not-allowed',
                                fontFamily: 'var(--font-body)', fontSize: 'var(--type-sm)', fontWeight: 500,
                            }}
                        >
                            {deleting ? 'Deleting...' : 'Delete'}
                        </button>
                    </div>
        </Dialog>

        {showRedeemModal && (
            <div style={{
                position: 'fixed', inset: 0, zIndex: 2000,
                display: 'flex', alignItems: 'center', justifyContent: 'center',
                background: 'rgba(0,0,0,0.6)',
            }}>
                <div className="glass-panel panel panel--spacious" style={{width: '360px', maxWidth: '90vw'}}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '1rem' }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                            <Gift size={16} color="var(--color-accent)" />
                            <h2 style={{
                                fontFamily: 'var(--font-heading)', fontSize: '1rem', fontWeight: 600,
                                color: 'var(--color-text-primary)', margin: 0,
                            }}>Redeem Beta Access</h2>
                        </div>
                        <button onClick={() => { setShowRedeemModal(false); setRedeemCode(''); setRedeemError(''); setRedeemSuccess('') }} style={{
                            background: 'none', border: 'none', cursor: 'pointer',
                            color: 'var(--color-text-secondary)', padding: '4px',
                        }}>
                            <X size={16} />
                        </button>
                    </div>
                    <p style={{ fontSize: 'var(--type-sm)', color: 'var(--color-text-secondary)', marginBottom: '1.2rem', lineHeight: 1.6 }}>
                        Enter your developer-issued code to unlock the paper trading and auto-execution features.
                    </p>
                    {redeemSuccess ? (
                        <div style={{
                            display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '0.75rem',
                            padding: '1rem 0',
                        }}>
                            <div style={{
                                width: '48px', height: '48px', borderRadius: '50%',
                                background: 'rgba(74,127,179,0.15)',
                                display: 'flex', alignItems: 'center', justifyContent: 'center',
                            }}>
                                <Check size={24} color="var(--color-accent)" strokeWidth={3} />
                            </div>
                            <p style={{ fontSize: 'var(--type-sm)', color: 'var(--color-accent-blue)', fontWeight: 600, textAlign: 'center', margin: 0 }}>
                                {redeemSuccess}
                            </p>
                            <p style={{ fontSize: 'var(--type-label)', color: 'var(--color-text-secondary)', textAlign: 'center', margin: 0 }}>
                                Refresh the page to see the Paper Trading panel.
                            </p>
                            <button onClick={() => window.location.reload()} style={{
                                padding: '0.5rem 1.5rem', background: 'var(--color-accent)',
                                border: 'none', borderRadius: '6px', color: 'var(--bg-color)',
                                cursor: 'pointer', fontFamily: 'var(--font-body)', fontSize: 'var(--type-sm)', fontWeight: 600,
                            }}>Refresh Now</button>
                        </div>
                    ) : (
                        <>
                            {redeemError && (
                                <div style={{
                                    background: 'rgba(232,145,145,0.10)', border: '1px solid rgba(232,145,145,0.22)',
                                    borderRadius: '8px', padding: '0.5rem 0.7rem', fontSize: 'var(--type-label)',
                                    color: 'var(--color-negative)', marginBottom: '0.8rem',
                                }}>{redeemError}</div>
                            )}
                            <input
                                value={redeemCode}
                                onChange={(e) => setRedeemCode(e.target.value.toUpperCase())}
                                onKeyDown={(e) => e.key === 'Enter' && handleRedeemCode()}
                                placeholder="XXXX-XXXX-XXXX-XXXX"
                                autoFocus
                                style={{
                                    width: '100%', padding: '0.6rem 0.8rem', boxSizing: 'border-box',
                                    background: 'rgba(255,255,255,0.03)', border: '1px solid var(--color-border)',
                                    borderRadius: '8px', color: 'var(--color-text-primary)', fontSize: 'var(--type-body)',
                                    fontFamily: 'var(--font-mono)', outline: 'none', marginBottom: '1rem',
                                    letterSpacing: '0.12em', textAlign: 'center',
                                }}
                            />
                            <div style={{ display: 'flex', gap: '0.6rem' }}>
                                <button onClick={() => { setShowRedeemModal(false); setRedeemCode(''); setRedeemError('') }} style={{
                                    flex: 1, padding: '0.5rem',
                                    background: 'transparent', border: '1px solid var(--color-border)',
                                    borderRadius: '6px', color: 'var(--color-text-secondary)',
                                    cursor: 'pointer', fontFamily: 'var(--font-body)', fontSize: 'var(--type-sm)',
                                }}>Cancel</button>
                                <button
                                    onClick={handleRedeemCode}
                                    disabled={!redeemCode.trim() || redeemLoading}
                                    style={{
                                        flex: 2, padding: '0.5rem',
                                        background: redeemCode.trim() && !redeemLoading ? 'var(--color-accent)' : 'rgba(74,127,179,0.3)',
                                        border: 'none', borderRadius: '6px',
                                        color: redeemCode.trim() && !redeemLoading ? 'var(--bg-color)' : 'rgba(5,7,13,0.5)',
                                        cursor: redeemCode.trim() && !redeemLoading ? 'pointer' : 'not-allowed',
                                        fontFamily: 'var(--font-body)', fontSize: 'var(--type-sm)', fontWeight: 600,
                                    }}
                                >
                                    {redeemLoading ? 'Verifying...' : 'Redeem Access'}
                                </button>
                            </div>
                        </>
                    )}
                </div>
            </div>
        )}
    </>);
};