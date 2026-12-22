import { describe, expect, it, vi } from 'vitest'
import { createFintI18n } from '../instance'

describe('parallel loadBlock deduplication', () => {
  it('calls the loader once for two concurrent loads of one block', async () => {
    const loader = vi.fn(async () => ({ k: 'v' }))
    const i18n = createFintI18n({ locale: 'en', loaders: { en: { a: loader } } })

    await Promise.all([i18n.loadBlock('a'), i18n.loadBlock('a')])

    expect(loader).toHaveBeenCalledTimes(1)
    expect(i18n.t('a.k')).toBe('v')
  })

  it('calls the loader once however many concurrent loads there are', async () => {
    const loader = vi.fn(async () => ({ k: 'v' }))
    const i18n = createFintI18n({ locale: 'en', loaders: { en: { a: loader } } })

    await Promise.all(Array.from({ length: 8 }, () => i18n.loadBlock('a')))

    expect(loader).toHaveBeenCalledTimes(1)
  })

  it('deduplicates even when a beforeLoadBlock subscriber is async', async () => {
    const loader = vi.fn(async () => ({ k: 'v' }))
    const i18n = createFintI18n({ locale: 'en', loaders: { en: { a: loader } } })
    i18n.hooks.on('beforeLoadBlock', async () => { await Promise.resolve() })

    await Promise.all([i18n.loadBlock('a'), i18n.loadBlock('a'), i18n.loadBlock('a')])

    expect(loader).toHaveBeenCalledTimes(1)
  })

  it('still emits beforeLoadBlock exactly once per deduplicated load', async () => {
    const loader = vi.fn(async () => ({ k: 'v' }))
    const before = vi.fn()
    const i18n = createFintI18n({ locale: 'en', loaders: { en: { a: loader } } })
    i18n.hooks.on('beforeLoadBlock', before)

    await Promise.all([i18n.loadBlock('a'), i18n.loadBlock('a')])

    expect(before).toHaveBeenCalledTimes(1)
  })

  it('does not deduplicate across locales', async () => {
    const en = vi.fn(async () => ({ k: 'v' }))
    const ru = vi.fn(async () => ({ k: 'з' }))
    const i18n = createFintI18n({ locale: 'en', loaders: { en: { a: en }, ru: { a: ru } } })

    await Promise.all([i18n.loadBlock('a', 'en'), i18n.loadBlock('a', 'ru')])

    expect(en).toHaveBeenCalledTimes(1)
    expect(ru).toHaveBeenCalledTimes(1)
  })

  it('reloads after the block has been unloaded', async () => {
    const loader = vi.fn(async () => ({ k: 'v' }))
    const i18n = createFintI18n({ locale: 'en', loaders: { en: { a: loader } } })

    await i18n.loadBlock('a')
    i18n.unloadBlock('a')
    await i18n.loadBlock('a')

    expect(loader).toHaveBeenCalledTimes(2)
  })

  it('releases the in-flight entry when the loader rejects', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    let attempt = 0
    const loader = vi.fn(async () => {
      attempt++
      if (attempt === 1) throw new Error('boom')
      return { k: 'v' }
    })
    const i18n = createFintI18n({ locale: 'en', loaders: { en: { a: loader } } })

    await expect(i18n.loadBlock('a')).rejects.toThrow('boom')
    await i18n.loadBlock('a')

    expect(i18n.t('a.k')).toBe('v')
    error.mockRestore()
  })

  it('deduplicates siblings served by one parent loader', async () => {
    const pages = vi.fn(async () => ({ a: { t: 'A' }, b: { t: 'B' } }))
    const i18n = createFintI18n({ locale: 'en', loaders: { en: { pages } } })

    await Promise.all([i18n.loadBlock('pages.a'), i18n.loadBlock('pages.b'), i18n.loadBlock('pages')])

    expect(pages).toHaveBeenCalledTimes(1)
    expect([i18n.t('pages.a.t'), i18n.t('pages.b.t')]).toEqual(['A', 'B'])
  })

  it('loads every requested block when addLoaders() lands between the requests', async () => {
    const pages = vi.fn(async () => ({ title: 'P' }))
    const i18n = createFintI18n({ locale: 'en', loaders: { en: { pages } } })

    const nested = i18n.loadBlock('pages.a')
    i18n.addLoaders({ en: { 'pages.a': async () => ({ t: 'A' }) } })
    await Promise.all([nested, i18n.loadBlock('pages')])

    expect([i18n.t('pages.title'), i18n.t('pages.a.t')]).toEqual(['P', 'A'])
    expect(pages).toHaveBeenCalledTimes(1)
  })

  it('runs loaders registered from beforeLoadBlock', async () => {
    const i18n = createFintI18n({ locale: 'en' })
    i18n.hooks.on('beforeLoadBlock', ({ block }) => {
      i18n.addLoaders({ en: { [block]: async () => ({ t: 'late' }) } })
    })

    await i18n.loadBlock('a')

    expect(i18n.t('a.t')).toBe('late')
  })

  it('prefers a closer loader registered from beforeLoadBlock over the parent', async () => {
    const parent = vi.fn(async () => ({ title: 'P' }))
    const closer = vi.fn(async () => ({ t: 'A' }))
    const i18n = createFintI18n({ locale: 'en', loaders: { en: { p: parent } } })
    const beforeLoadBlock = vi.fn(() => { i18n.addLoaders({ en: { 'p.a': closer } }) })
    i18n.hooks.on('beforeLoadBlock', beforeLoadBlock)

    await i18n.loadBlock('p.a')

    expect(i18n.t('p.a.t')).toBe('A')
    expect([beforeLoadBlock, parent, closer].map(fn => fn.mock.calls.length)).toEqual([1, 0, 1])
  })
})
