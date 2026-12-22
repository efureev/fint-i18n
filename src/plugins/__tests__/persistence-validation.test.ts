import { describe, expect, it, vi } from 'vitest'
import { createFintI18n } from '../../core/instance'
import { PersistencePlugin } from '../persistence'

function makeStorage(value: string | null) {
  return {
    getItem: vi.fn().mockReturnValue(value),
    setItem: vi.fn(),
    removeItem: vi.fn(),
    clear: vi.fn(),
    key: vi.fn(),
    length: 0,
  } as unknown as Storage
}

describe('PersistencePlugin: stored locale validation', () => {
  it('accepts a locale known from loaders', () => {
    const i18n = createFintI18n({
      locale: 'en',
      loaders: { en: { a: async () => ({}) }, ru: { a: async () => ({}) } },
      plugins: [new PersistencePlugin({ storage: makeStorage('ru'), syncTabs: false })],
    })

    expect(i18n.locale.value).toBe('ru')
  })

  it('rejects a locale that no loader declares', () => {
    const i18n = createFintI18n({
      locale: 'en',
      loaders: { en: { a: async () => ({}) } },
      plugins: [new PersistencePlugin({ storage: makeStorage('totally-unknown'), syncTabs: false })],
    })

    expect(i18n.locale.value).toBe('en')
  })

  it('ignores a stored locale when nothing is known about locales', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})

    const i18n = createFintI18n({
      locale: 'en',
      plugins: [new PersistencePlugin({ storage: makeStorage('totally-unknown'), syncTabs: false })],
    })

    expect(i18n.locale.value).toBe('en')
    expect(warn.mock.calls[0][0]).toContain('cannot tell which locales exist')

    warn.mockRestore()
  })

  it('warns about unknown locales only once', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const storage = makeStorage('x')
    const plugin = new PersistencePlugin({ storage, syncTabs: false })

    const i18n = createFintI18n({ locale: 'en', plugins: [plugin] })
    plugin.install(i18n)

    expect(warn).toHaveBeenCalledOnce()

    warn.mockRestore()
  })

  it('accepts a locale from an explicit allowlist even without loaders', () => {
    const i18n = createFintI18n({
      locale: 'en',
      plugins: [new PersistencePlugin({ storage: makeStorage('ru'), syncTabs: false, allowedLocales: ['en', 'ru'] })],
    })

    expect(i18n.locale.value).toBe('ru')
  })

  it('lets the allowlist override what loaders declare', () => {
    const i18n = createFintI18n({
      locale: 'en',
      loaders: { en: { a: async () => ({}) }, ru: { a: async () => ({}) } },
      plugins: [new PersistencePlugin({ storage: makeStorage('ru'), syncTabs: false, allowedLocales: ['en'] })],
    })

    expect(i18n.locale.value).toBe('en')
  })

  it('falls back to locales present in already merged messages', () => {
    const i18n = createFintI18n({ locale: 'en' })
    i18n.mergeMessages('ru', 'a', { k: 'ру' })

    const plugin = new PersistencePlugin({ storage: makeStorage('ru'), syncTabs: false })
    plugin.install(i18n)

    expect(i18n.locale.value).toBe('ru')
  })

  // Локаль в хранилище обычно пришла из браузера, то есть с регионом.
  it('negotiates a stored regional locale down to its base language', () => {
    const i18n = createFintI18n({
      locale: 'en',
      plugins: [new PersistencePlugin({
        storage: makeStorage('ru-RU'),
        syncTabs: false,
        allowedLocales: ['en', 'ru'],
      })],
    })

    expect(i18n.locale.value).toBe('ru')
  })

  it('keeps preferring an exactly matching regional locale', () => {
    const i18n = createFintI18n({
      locale: 'en',
      plugins: [new PersistencePlugin({
        storage: makeStorage('ru-RU'),
        syncTabs: false,
        allowedLocales: ['en', 'ru', 'ru-RU'],
      })],
    })

    expect(i18n.locale.value).toBe('ru-RU')
  })

  it('still rejects a stored locale of an unrelated language', () => {
    const i18n = createFintI18n({
      locale: 'en',
      loaders: { en: { a: async () => ({}) }, ru: { a: async () => ({}) } },
      plugins: [new PersistencePlugin({ storage: makeStorage('pt-BR'), syncTabs: false })],
    })

    expect(i18n.locale.value).toBe('en')
  })
})

describe('PersistencePlugin: хранилище недоступно', () => {
  it('запрет на само обращение к localStorage не роняет приложение', () => {
    const original = Object.getOwnPropertyDescriptor(window, 'localStorage')
    Object.defineProperty(window, 'localStorage', {
      configurable: true,
      get() { throw new DOMException('denied', 'SecurityError') },
    })

    try {
      expect(() => createFintI18n({ locale: 'en', plugins: [new PersistencePlugin()] })).not.toThrow()
    }
    finally {
      if (original) Object.defineProperty(window, 'localStorage', original)
      else delete (window as any).localStorage
    }
  })

  it('переполненная квота не отклоняет setLocale', async () => {
    const storage = makeStorage(null)
    storage.setItem = () => { throw new Error('quota') }
    const i18n = createFintI18n({ locale: 'en', plugins: [new PersistencePlugin({ storage, syncTabs: false })] })

    await expect(i18n.setLocale('ru')).resolves.toBeUndefined()
    expect(i18n.locale.value).toBe('ru')
  })

  it('brings back the region the user chose: dates depend on it', async () => {
    const stored = new Map<string, string>()
    const storage = {
      getItem: (key: string) => stored.get(key) ?? null,
      setItem: (key: string, value: string) => { stored.set(key, value) },
    } as Storage
    const create = () => createFintI18n({
      locale: 'en',
      loaders: { en: { a: async () => ({}) }, ru: { a: async () => ({}) } },
      plugins: [new PersistencePlugin({ storage, syncTabs: false })],
    })

    await create().setLocale('en-GB')

    expect(create().locale.value).toBe('en-GB')
  })

  it('keeps a region served by a dictionary in its script', () => {
    const i18n = createFintI18n({
      locale: 'en',
      loaders: { 'en': { a: async () => ({}) }, 'zh-Hans': { a: async () => ({}) }, 'zh-Hant': { a: async () => ({}) } },
      plugins: [new PersistencePlugin({ storage: makeStorage('zh-TW'), syncTabs: false })],
    })

    expect(i18n.locale.value).toBe('zh-TW')
  })

  it.each(['en-<script>', 'en-gb', 'en-'])('does not take a malformed tag for a region: %s', (stored) => {
    const i18n = createFintI18n({
      locale: 'ru',
      loaders: { en: { a: async () => ({}) }, ru: { a: async () => ({}) } },
      plugins: [new PersistencePlugin({ storage: makeStorage(stored), syncTabs: false })],
    })

    expect(['en', 'ru']).toContain(i18n.locale.value)
  })
})
