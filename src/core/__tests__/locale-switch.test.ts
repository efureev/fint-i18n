import { describe, it, expect, vi } from 'vitest'
import { FintI18n } from '../instance'

describe('FintI18n Locale Switching', () => {
  it('should switch locale and update translations', async () => {
    const i18n = new FintI18n({
      locale: 'en',
      loaders: {
        en: {
          common: async () => ({ welcome: 'Welcome' })
        },
        ru: {
          common: async () => ({ welcome: 'Добро пожаловать' })
        }
      }
    })

    await i18n.loadBlock('common')
    expect(i18n.t('common.welcome')).toBe('Welcome')

    i18n.registerUsage('common')
    await i18n.setLocale('ru')
    expect(i18n.locale.value).toBe('ru')
    
    expect(i18n.t('common.welcome')).toBe('Добро пожаловать')
  })

  it('should load blocks when locale.value is changed directly', async () => {
    const i18n = new FintI18n({
      locale: 'en',
      loaders: {
        en: { common: async () => ({ welcome: 'Welcome' }) },
        ru: { common: async () => ({ welcome: 'Привет' }) }
      }
    })

    i18n.registerUsage('common')
    await i18n.loadBlock('common')
    
    // Дожидаемся полного переключения: локаль применяется после загрузки блоков
    const localeChanged = new Promise(resolve => i18n.hooks.on('onLocaleChange', resolve))

    i18n.locale.value = 'ru'

    await localeChanged

    expect(i18n.locale.value).toBe('ru')
    expect(i18n.t('common.welcome')).toBe('Привет')
  })

  it('should emit onLocaleChange hook', async () => {
    const i18n = new FintI18n({ locale: 'en' })
    const spy = vi.fn()
    i18n.hooks.on('onLocaleChange', spy)

    await i18n.setLocale('ru')
    expect(spy).toHaveBeenCalledWith({ locale: 'ru', previous: 'en' })
  })

  it('should keep the current locale until used blocks for the next locale are loaded', async () => {
    let resolveRuCommon: ((value: { welcome: string }) => void) | undefined

    const i18n = new FintI18n({
      locale: 'en',
      fallbackLocale: 'en',
      loaders: {
        en: {
          common: async () => ({ welcome: 'Welcome' }),
        },
        ru: {
          common: () => new Promise(resolve => {
            resolveRuCommon = resolve
          }),
        },
      },
    })
    const onLocaleChange = vi.fn()

    i18n.hooks.on('onLocaleChange', onLocaleChange)
    i18n.registerUsage('common')
    await i18n.loadBlock('common')

    const switchPromise = i18n.setLocale('ru')

    await Promise.resolve()

    expect(i18n.locale.value).toBe('en')
    expect(i18n.t('common.welcome')).toBe('Welcome')
    expect(onLocaleChange).not.toHaveBeenCalled()

    resolveRuCommon?.({ welcome: 'Добро пожаловать' })
    await switchPromise

    expect(i18n.locale.value).toBe('ru')
    expect(i18n.t('common.welcome')).toBe('Добро пожаловать')
    expect(onLocaleChange).toHaveBeenCalledWith({ locale: 'ru', previous: 'en' })
  })

  it('возврат к текущей локали отменяет незавершённый переход', async () => {
    let release!: (messages: { welcome: string }) => void
    const i18n = new FintI18n({
      locale: 'en',
      loaders: {
        en: { common: async () => ({ welcome: 'Welcome' }) },
        ru: { common: () => new Promise((resolve) => { release = resolve }) },
      },
    })
    const onLocaleChange = vi.fn()
    i18n.hooks.on('onLocaleChange', onLocaleChange)
    i18n.registerUsage('common')
    await i18n.loadBlock('common')

    const toRussian = i18n.setLocale('ru')
    await vi.waitFor(() => expect(release).toBeTypeOf('function'))
    await i18n.setLocale('en')
    release({ welcome: 'Добро пожаловать' })
    await toRussian

    expect(i18n.locale.value).toBe('en')
    // Плагин, зеркалящий локаль наружу, мог уже показать `ru` — ему нужен сигнал.
    expect(onLocaleChange.mock.calls).toEqual([[{ locale: 'en', previous: 'en' }]])
  })

  it('setLocale с текущей локалью без незавершённого перехода молчит', async () => {
    const i18n = new FintI18n({ locale: 'en' })
    const onLocaleChange = vi.fn()
    i18n.hooks.on('onLocaleChange', onLocaleChange)

    await i18n.setLocale('en')
    await i18n.setLocale('ru')
    await i18n.setLocale('ru')

    expect(onLocaleChange.mock.calls).toEqual([[{ locale: 'ru', previous: 'en' }]])
  })
})

describe('setLocale и блоки, которые не загрузились или появились последними', () => {
  it('повторные запросы той же локали не повторяют отказ загрузки', async () => {
    const loader = vi.fn(async () => { throw new Error('offline') })
    const i18n = new FintI18n({ locale: 'en', loaders: { ru: { a: loader } } })
    const onError = vi.fn()
    i18n.hooks.on('onError', onError)
    i18n.registerUsage('a')

    await Promise.all([i18n.setLocale('ru'), i18n.setLocale('ru'), i18n.setLocale('ru')])

    expect(i18n.locale.value).toBe('ru')
    expect(loader).toHaveBeenCalledTimes(1)
    expect(onError).toHaveBeenCalledTimes(1)
  })

  it('ожидающий чужую загрузку дожидается и блока, который зарегистрировали тем временем', async () => {
    let release!: () => void
    const gate = new Promise<void>((resolve) => { release = resolve })
    const i18n = new FintI18n({
      locale: 'en',
      loaders: { ru: { a: async () => { await gate; throw new Error('offline') }, b: async () => ({ x: 'ru b' }) } },
    })
    i18n.hooks.on('onError', () => {})
    i18n.registerUsage('a')

    const first = i18n.loadUsedBlocks('ru')
    const second = i18n.loadUsedBlocks('ru')
    i18n.registerUsage('b')
    release()
    await second

    expect(i18n.isBlockLoaded('b', 'ru')).toBe(true)
    await first
  })

  // Компонент может смонтироваться в любой момент перехода, в том числе между
  // концом загрузки и сменой локали.
  it('блок, зарегистрированный под конец загрузки, не остаётся на прежнем языке', async () => {
    const lost: number[] = []

    for (let ticks = 0; ticks < 40; ticks++) {
      let release!: () => void
      const gate = new Promise<void>((resolve) => { release = resolve })
      const i18n = new FintI18n({
        locale: 'en',
        loaders: {
          en: { a: async () => ({ x: 'en a' }), b: async () => ({ x: 'en b' }) },
          ru: { a: async () => { await gate; return { x: 'ru a' } }, b: async () => ({ x: 'ru b' }) },
        },
      })
      i18n.registerUsage('a')
      await i18n.loadBlock('a')

      const switched = i18n.setLocale('ru')
      await new Promise(resolve => setTimeout(resolve))
      release()
      for (let i = 0; i < ticks; i++) await Promise.resolve()
      i18n.registerUsage('b')
      const loaded = i18n.loadBlock('b')
      await Promise.all([switched, loaded])

      if (i18n.t('b.x') !== 'ru b') lost.push(ticks)
    }

    expect(lost).toEqual([])
  })
})
