import { create } from 'zustand'
import { setFocusToken } from '../services/marketApi'

const useUiStore = create((set) => ({
  activeTab: 'live',
  selectedOption: null,
  isLoadingData: false,
  sseConnected: true,
  archiveLoading: true,

  setActiveTab: (tab) => set({ activeTab: tab }),

  setSelectedOption: (opt) => {
    set({ selectedOption: opt })
    if (opt?.token) {
      setFocusToken(opt.token).catch(e => console.error("Focus token error:", e))
    }
  },

  setLoadingData: (val) => set({ isLoadingData: val }),
  lastUpdate: Date.now(),

  setSseConnected: (val) => set({ sseConnected: val }),
  setArchiveLoading: (val) => set({ archiveLoading: val }),
  setLastUpdate: () => set({ lastUpdate: Date.now() }),
}))

export default useUiStore
