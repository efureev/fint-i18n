import { describe, it, expect, vi } from 'vitest'
import { createFintI18n } from '../../core/instance'
import { PersistencePlugin } from '../../plugins/persistence'

describe('PersistencePlugin', () => {
  it('should load locale from storage', () => {
    const storage = {
      getItem: vi.fn().mockReturnValue('ru'),
      setItem: vi.fn(),
      removeItem: vi.fn(),
      clear: vi.fn(),
      key: vi.fn(),
      length: 0
    }
    
    const i18n = createFintI18n({
      locale: 'en',
      plugins: [new PersistencePlugin({ storage, allowedLocales: ['en', 'ru'] })]
    })
    
    expect(i18n.locale.value).toBe('ru')
  })

  it('should use a custom storage key', async () => {
    const storage = {
      getItem: vi.fn().mockReturnValue('fr'),
      setItem: vi.fn(),
      removeItem: vi.fn(),
      clear: vi.fn(),
      key: vi.fn(),
      length: 0
    }

    const i18n = createFintI18n({
      locale: 'en',
      plugins: [new PersistencePlugin({ storage, key: 'custom-locale-key', allowedLocales: ['en', 'fr', 'de'] })]
    })

    expect(storage.getItem).toHaveBeenCalledWith('custom-locale-key')
    expect(i18n.locale.value).toBe('fr')

    await i18n.setLocale('de')

    expect(storage.setItem).toHaveBeenCalledWith('custom-locale-key', 'de')
  })

  it('should save locale to storage on change', async () => {
    const storage = {
      getItem: vi.fn(),
      setItem: vi.fn(),
      removeItem: vi.fn(),
      clear: vi.fn(),
      key: vi.fn(),
      length: 0
    }
    
    const i18n = createFintI18n({
      locale: 'en',
      plugins: [new PersistencePlugin({ storage })]
    })
    
    await i18n.setLocale('es')
    expect(storage.setItem).toHaveBeenCalledWith('fint-i18n-locale', 'es')
  })

  it('should skip persistence when storage is unavailable', async () => {
    const i18n = createFintI18n({
      locale: 'en',
      plugins: [new PersistencePlugin({ storage: undefined })]
    })

    await i18n.setLocale('ru')

    expect(i18n.locale.value).toBe('ru')
  })

  it('should sync locale changes from storage events when syncTabs is enabled', async () => {
    const storage = {
      getItem: vi.fn(),
      setItem: vi.fn(),
      removeItem: vi.fn(),
      clear: vi.fn(),
      key: vi.fn(),
      length: 0
    }

    const addEventListener = vi.fn<(type: string, listener: (event: StorageEvent) => void) => void>()
    const originalWindow = globalThis.window
    const windowStub = {
      addEventListener,
      localStorage: storage
    } as unknown as Window & typeof globalThis

    Object.defineProperty(globalThis, 'window', {
      configurable: true,
      writable: true,
      value: windowStub
    })

    try {
      const i18n = createFintI18n({
        locale: 'en',
        plugins: [new PersistencePlugin({ storage, syncTabs: true, allowedLocales: ['en', 'pl'] })]
      })

      const storageHandler = addEventListener.mock.calls[0]?.[1] as ((event: StorageEvent) => void) | undefined

      expect(addEventListener).toHaveBeenCalledWith('storage', expect.any(Function))

      storageHandler?.({
        key: 'fint-i18n-locale',
        newValue: 'pl'
      } as StorageEvent)

      expect(i18n.locale.value).toBe('pl')
    }
    finally {
      Object.defineProperty(globalThis, 'window', {
        configurable: true,
        writable: true,
        value: originalWindow
      })
    }
  })
})

describe('PersistencePlugin: storage guards', () => {
  it('does nothing when the storage object has no getItem', () => {
    const broken = { setItem: vi.fn() } as unknown as Storage

    const i18n = createFintI18n({
      locale: 'en',
      plugins: [new PersistencePlugin({ storage: broken, syncTabs: false, allowedLocales: ['en', 'ru'] })],
    })

    expect(i18n.locale.value).toBe('en')
    expect(() => i18n.dispose()).not.toThrow()
  })

  it('ignores storage events for a different key', async () => {
    const storage = {
      getItem: vi.fn().mockReturnValue(null),
      setItem: vi.fn(),
      removeItem: vi.fn(),
      clear: vi.fn(),
      key: vi.fn(),
      length: 0,
    }

    const listeners: ((event: StorageEvent) => void)[] = []
    const original = globalThis.window
    Object.defineProperty(globalThis, 'window', {
      configurable: true,
      writable: true,
      value: {
        addEventListener: (_: string, fn: (event: StorageEvent) => void) => listeners.push(fn),
        removeEventListener: vi.fn(),
        localStorage: storage,
      },
    })

    try {
      const i18n = createFintI18n({
        locale: 'en',
        plugins: [new PersistencePlugin({ storage, syncTabs: true, allowedLocales: ['en', 'ru'] })],
      })

      listeners[0]({ key: 'somebody-elses-key', newValue: 'ru' } as StorageEvent)
      await Promise.resolve()
      expect(i18n.locale.value).toBe('en')

      listeners[0]({ key: 'fint-i18n-locale', newValue: 'ru' } as StorageEvent)
      await Promise.resolve()
      expect(i18n.locale.value).toBe('ru')
    }
    finally {
      Object.defineProperty(globalThis, 'window', { configurable: true, writable: true, value: original })
    }
  })

  it('ignores a storage event clearing the value', async () => {
    const storage = {
      getItem: vi.fn().mockReturnValue(null),
      setItem: vi.fn(),
      removeItem: vi.fn(),
      clear: vi.fn(),
      key: vi.fn(),
      length: 0,
    }

    const listeners: ((event: StorageEvent) => void)[] = []
    const original = globalThis.window
    Object.defineProperty(globalThis, 'window', {
      configurable: true,
      writable: true,
      value: {
        addEventListener: (_: string, fn: (event: StorageEvent) => void) => listeners.push(fn),
        removeEventListener: vi.fn(),
        localStorage: storage,
      },
    })

    try {
      const i18n = createFintI18n({
        locale: 'en',
        plugins: [new PersistencePlugin({ storage, syncTabs: true, allowedLocales: ['en', 'ru'] })],
      })

      listeners[0]({ key: 'fint-i18n-locale', newValue: null } as StorageEvent)
      await Promise.resolve()

      expect(i18n.locale.value).toBe('en')
    }
    finally {
      Object.defineProperty(globalThis, 'window', { configurable: true, writable: true, value: original })
    }
  })

  it('отменённый переход не оставляет в хранилище чужую локаль', async () => {
    let release!: (messages: { k: string }) => void
    const stored = new Map([['fint-i18n-locale', 'en']])
    const storage = {
      getItem: (key: string) => stored.get(key) ?? null,
      setItem: (key: string, value: string) => { stored.set(key, value) },
    } as Storage
    const i18n = createFintI18n({
      locale: 'en',
      plugins: [new PersistencePlugin({ storage, syncTabs: false })],
      loaders: {
        en: { a: async () => ({ k: 'en' }) },
        ru: { a: () => new Promise((resolve) => { release = resolve }) },
      },
    })
    i18n.registerUsage('a')
    await i18n.loadBlock('a')

    // Другая вкладка записала `ru`, эта начала переход, но пользователь выбрал `en`.
    stored.set('fint-i18n-locale', 'ru')
    const toRussian = i18n.setLocale('ru')
    await vi.waitFor(() => expect(release).toBeTypeOf('function'))
    await i18n.setLocale('en')
    release({ k: 'ru' })
    await toRussian

    expect(stored.get('fint-i18n-locale')).toBe('en')
  })
})

describe('options passed as undefined', () => {
  it('mean the default, as if they were omitted', async () => {
    const setItem = vi.fn()
    const storage = { getItem: () => null, setItem } as unknown as Storage
    const i18n = createFintI18n({
      locale: 'en',
      plugins: [new PersistencePlugin({ storage, key: undefined, syncTabs: undefined })],
    })

    await i18n.setLocale('ru')
    expect(setItem).toHaveBeenCalledWith('fint-i18n-locale', 'ru')

    window.dispatchEvent(new StorageEvent('storage', { key: 'fint-i18n-locale', newValue: 'en' }))
    expect(i18n.locale.value).toBe('ru')
    i18n.mergeMessages('en', 'a', {})
    window.dispatchEvent(new StorageEvent('storage', { key: 'fint-i18n-locale', newValue: 'en' }))
    expect(i18n.locale.value).toBe('en')
    i18n.dispose()
  })
})

describe('две вкладки', () => {
  /** Общее хранилище: событие получает только другая вкладка и отдельной задачей, как в браузере. */
  function openTabs() {
    let value: string | null = null
    const tabs: { listeners: ((event: any) => void)[] }[] = []
    const loaders = { en: { a: async () => ({ x: 'en' }) }, ru: { a: async () => ({ x: 'ru' }) }, es: { a: async () => ({ x: 'es' }) } }

    const open = () => {
      const tab = { listeners: [] as ((event: any) => void)[] }
      tabs.push(tab)
      const storage = {
        getItem: () => value,
        setItem: (key: string, next: string) => {
          if (next === value) return
          value = next
          for (const other of tabs) {
            if (other !== tab) setTimeout(() => other.listeners.forEach(listener => listener({ key, newValue: next })))
          }
        },
      } as unknown as Storage

      const listen = vi.spyOn(window, 'addEventListener').mockImplementation((type: string, listener: any) => {
        if (type === 'storage') tab.listeners.push(listener)
      })
      const i18n = createFintI18n({ locale: 'en', loaders, plugins: [new PersistencePlugin({ storage })] })
      listen.mockRestore()

      const switches: string[] = []
      i18n.hooks.on('onLocaleChange', ({ locale }) => { switches.push(locale) })

      return { i18n, switches }
    }

    return { first: open(), second: open(), stored: () => value }
  }

  const settle = () => new Promise(resolve => setTimeout(resolve, 50))

  it('два переключения подряд не гоняют язык между вкладками', async () => {
    const { first, second, stored } = openTabs()

    void first.i18n.setLocale('ru')
    void first.i18n.setLocale('en')
    await settle()

    expect(first.switches).toEqual(['ru', 'en'])
    expect(second.switches).toEqual(['ru', 'en'])
    expect(stored()).toBe('en')
  })

  it('собственный выбор во второй вкладке доезжает до первой', async () => {
    const { first, second, stored } = openTabs()

    await first.i18n.setLocale('ru')
    await settle()
    await second.i18n.setLocale('es')
    await settle()
    await second.i18n.setLocale('ru')
    await settle()

    expect(first.i18n.locale.value).toBe('ru')
    expect(first.switches).toEqual(['ru', 'es', 'ru'])
    expect(stored()).toBe('ru')
  })
})
