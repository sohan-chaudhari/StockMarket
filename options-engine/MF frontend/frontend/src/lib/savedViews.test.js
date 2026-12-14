import { describe, it, expect, beforeEach } from 'vitest'
import {
  SCREENS_KEY,
  WATCHLIST_KEY,
  listScreens,
  saveScreen,
  removeScreen,
  renameScreen,
  listWatchlist,
  addToWatchlist,
  removeFromWatchlist,
  isInWatchlist,
} from './savedViews'

beforeEach(() => {
  window.localStorage.clear()
})

describe('saved screens', () => {
  it('persists a screen and lists it back', () => {
    const screen = saveScreen({
      name: 'High Sharpe',
      note: 'good risk-adjusted',
      filters: { categories: ['Equity'], ranges: { cagr: { min: 12 } } },
      sort: { key: 'cagr', dir: 'desc' },
    })

    expect(screen.id).toBeTruthy()
    expect(screen.name).toBe('High Sharpe')
    expect(screen.filters.categories).toEqual(['Equity'])

    const all = listScreens()
    expect(all).toHaveLength(1)
    expect(all[0].id).toBe(screen.id)
  })

  it('falls back to an untitled name', () => {
    expect(saveScreen({ name: '   ' }).name).toBe('Untitled screen')
    expect(saveScreen({}).name).toBe('Untitled screen')
  })

  it('lists newest first', () => {
    saveScreen({ name: 'A' })
    saveScreen({ name: 'B' })
    expect(listScreens().map((s) => s.name)).toEqual(['B', 'A'])
  })

  it('removes a screen by id', () => {
    const screen = saveScreen({ name: 'Remove me' })
    expect(removeScreen(screen.id)).toBe(true)
    expect(listScreens()).toHaveLength(0)
    expect(removeScreen(screen.id)).toBe(false)
    expect(removeScreen('missing')).toBe(false)
    expect(removeScreen(null)).toBe(false)
  })

  it('renames a screen and reports a miss', () => {
    const screen = saveScreen({ name: 'Old' })
    const updated = renameScreen(screen.id, 'New')
    expect(updated.name).toBe('New')
    expect(listScreens()[0].name).toBe('New')
    expect(renameScreen('missing', 'x')).toBeNull()
    expect(renameScreen(null, 'x')).toBeNull()
  })

  it('stores screens under the documented key', () => {
    saveScreen({ name: 'Keyed' })
    expect(JSON.parse(window.localStorage.getItem(SCREENS_KEY))).toHaveLength(1)
  })
})

describe('watchlist', () => {
  it('adds, checks, lists and removes a fund', () => {
    const entry = addToWatchlist({ scheme_code: 123, scheme_name: 'Axis Bluechip' })
    expect(entry.scheme_code).toBe('123')
    expect(entry.scheme_name).toBe('Axis Bluechip')

    expect(isInWatchlist(123)).toBe(true)
    expect(isInWatchlist('123')).toBe(true)
    expect(listWatchlist()).toHaveLength(1)

    expect(removeFromWatchlist(123)).toBe(true)
    expect(isInWatchlist(123)).toBe(false)
    expect(removeFromWatchlist(123)).toBe(false)
  })

  it('refreshes an existing fund instead of duplicating it', () => {
    addToWatchlist({ scheme_code: 7, scheme_name: 'Old name' })
    addToWatchlist({ scheme_code: 7, scheme_name: 'New name', composite_score: 88 })
    const all = listWatchlist()
    expect(all).toHaveLength(1)
    expect(all[0].scheme_name).toBe('New name')
    expect(all[0].composite_score).toBe(88)
  })

  it('ignores entries without a scheme code', () => {
    expect(addToWatchlist(null)).toBeNull()
    expect(addToWatchlist({})).toBeNull()
    expect(addToWatchlist({ scheme_code: '' })).toBeNull()
    expect(listWatchlist()).toHaveLength(0)
  })

  it('stores funds under the documented key', () => {
    addToWatchlist({ scheme_code: 9, scheme_name: 'X' })
    expect(JSON.parse(window.localStorage.getItem(WATCHLIST_KEY))).toHaveLength(1)
  })
})

describe('malformed storage never throws', () => {
  beforeEach(() => {
    window.localStorage.setItem(SCREENS_KEY, '{not valid json')
    window.localStorage.setItem(WATCHLIST_KEY, 'also not json')
  })

  it('degrades to empty lists', () => {
    expect(() => listScreens()).not.toThrow()
    expect(() => listWatchlist()).not.toThrow()
    expect(listScreens()).toEqual([])
    expect(listWatchlist()).toEqual([])
  })

  it('save / remove / rename / watchlist helpers stay safe', () => {
    expect(() => saveScreen({ name: 'After corruption' })).not.toThrow()
    expect(removeScreen('x')).toBe(false)
    expect(renameScreen('x', 'y')).toBeNull()
    expect(addToWatchlist(null)).toBeNull()
    expect(isInWatchlist(null)).toBe(false)
    expect(removeFromWatchlist(null)).toBe(false)
  })

  it('handles non-array JSON payloads', () => {
    window.localStorage.setItem(SCREENS_KEY, JSON.stringify({ oops: true }))
    window.localStorage.setItem(WATCHLIST_KEY, JSON.stringify('nope'))
    expect(listScreens()).toEqual([])
    expect(listWatchlist()).toEqual([])
  })
})
