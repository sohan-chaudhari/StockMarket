import { create } from 'zustand'

const usePaperTradingStore = create((set, get) => ({
  // Account summary
  account: null,

  // Active (filled) positions — from /api/paper/positions
  positions: [],

  // Full order book — from /api/paper/orders
  orders: [],

  // Trade history — from /api/paper/history
  history: [],
  historyStats: null,
  historyLoaded: false,

  // Auto-execution config — from /api/paper/config
  config: null,

  loading: false,

  // ── Setters ────────────────────────────────────────────────────────────────

  setAccount: (account) => set({ account }),

  setPositions: (positions) => set({ positions }),

  setOrders: (orders) => set({ orders }),

  setHistory: (data) => set({
    history: data.trades || [],
    historyStats: (({ trades, ...stats }) => stats)(data),
    historyLoaded: true,
  }),

  setConfig: (config) => set({ config }),

  setLoading: (loading) => set({ loading }),

  // ── Granular mutations ────────────────────────────────────────────────────

  removePosition: (id) => set((state) => ({
    positions: state.positions.filter((p) => p.id !== id),
  })),

  updateOrderInBook: (id, patch) => set((state) => ({
    orders: state.orders.map((o) => o.id === id ? { ...o, ...patch } : o),
  })),

  removeOrderFromBook: (id) => set((state) => ({
    orders: state.orders.filter((o) => o.id !== id),
  })),

  toggleAutoExecute: () => {
    const current = get().config
    if (!current) return
    set({ config: { ...current, auto_execute_enabled: !current.auto_execute_enabled } })
  },
}))

export default usePaperTradingStore
