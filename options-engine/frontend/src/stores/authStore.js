import { create } from 'zustand'

const useAuthStore = create((set) => ({
  token: null,
  user: null,
  authLoading: true,
  setAuth: (token, user) => set({ token, user, authLoading: false }),
  clearAuth: () => set({ token: null, user: null }),
  initialize: async () => {
    try {
      const res = await fetch('/api/auth/refresh', { method: 'POST' })
      if (!res.ok) {
        set({ token: null, user: null, authLoading: false })
        return
      }
      const data = await res.json()
      if (data.access_token) {
        set({ token: data.access_token, user: data.user || null, authLoading: false })
      } else {
        set({ token: null, user: null, authLoading: false })
      }
    } catch {
      set({ token: null, user: null, authLoading: false })
    }
  },
}))

export default useAuthStore
