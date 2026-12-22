import { describe, expect, it, vi } from 'vitest'
import { nextTick, reactive, ref, type Ref, type WritableComputedRef } from 'vue'
import { createFintI18n } from '../../core/instance'
import { BridgePlugin, type BridgeOptions } from '../../plugins/bridge'
import { PersistencePlugin } from '../../plugins/persistence'

describe('BridgePlugin', () => {
  it('should sync locale from vue-i18n composer to fint-i18n', async () => {
    const vueI18n = {
      locale: ref('ru'),
      t: vi.fn((key: string) => key),
    }

    const i18n = createFintI18n({
      locale: 'en',
      plugins: [new BridgePlugin({ i18n: vueI18n })],
    })

    expect(i18n.locale.value).toBe('ru')

    vueI18n.locale.value = 'es'
    await nextTick()

    expect(i18n.locale.value).toBe('es')
  })

  it('should sync locale from fint-i18n to vue-i18n composer', async () => {
    const vueI18n = {
      locale: ref('en'),
      t: vi.fn((key: string) => key),
    }

    const i18n = createFintI18n({
      locale: 'en',
      plugins: [new BridgePlugin({ i18n: vueI18n })],
    })

    await i18n.setLocale('fr')

    expect(vueI18n.locale.value).toBe('fr')
  })

  it('should sync locale with a reactive legacy vue-i18n instance', async () => {
    const vueI18n = reactive({
      locale: 'en',
      t: vi.fn((key: string) => key),
    })

    const i18n = createFintI18n({
      locale: 'en',
      plugins: [new BridgePlugin({ i18n: vueI18n })],
    })

    vueI18n.locale = 'de'
    await nextTick()
    expect(i18n.locale.value).toBe('de')

    await i18n.setLocale('it')
    expect(vueI18n.locale).toBe('it')
  })

  it('should use vue-i18n as a fallback translator and forward params', () => {
    const vueI18n = {
      locale: ref('en'),
      t: vi.fn((key: string, params?: { name?: string }) => {
        if (key === 'common.greeting') {
          return `Hello ${params?.name}`
        }

        return key
      }),
    }

    const i18n = createFintI18n({
      locale: 'en',
      plugins: [new BridgePlugin({ i18n: vueI18n })],
    })

    expect(i18n.t('common.greeting', { name: 'John' })).toBe('Hello John')
    expect(vueI18n.t).toHaveBeenCalledWith('common.greeting', { name: 'John' })
    expect(i18n.t('common.missing')).toBe('common.missing')
  })

  it('возврат vue-i18n к прежней локали отменяет незавершённый переход', async () => {
    let release!: (messages: { k: string }) => void
    const vueI18n = { locale: ref('en'), t: (key: string) => key }
    const i18n = createFintI18n({
      locale: 'en',
      plugins: [new BridgePlugin({ i18n: vueI18n })],
      loaders: {
        en: { a: async () => ({ k: 'en' }) },
        ru: { a: () => new Promise((resolve) => { release = resolve }) },
      },
    })
    i18n.registerUsage('a')
    await i18n.loadBlock('a')

    vueI18n.locale.value = 'ru'
    await vi.waitFor(() => expect(release).toBeTypeOf('function'))
    vueI18n.locale.value = 'en'
    release({ k: 'ru' })
    await new Promise(resolve => setTimeout(resolve))

    expect([i18n.locale.value, vueI18n.locale.value]).toEqual(['en', 'en'])
  })

  it('отмена перехода со стороны fint-i18n возвращает и vue-i18n', async () => {
    let release!: (messages: { k: string }) => void
    const vueI18n = { locale: ref('en'), t: (key: string) => key }
    const i18n = createFintI18n({
      locale: 'en',
      plugins: [new BridgePlugin({ i18n: vueI18n })],
      loaders: {
        en: { a: async () => ({ k: 'en' }) },
        ru: { a: () => new Promise((resolve) => { release = resolve }) },
      },
    })
    i18n.registerUsage('a')
    await i18n.loadBlock('a')

    vueI18n.locale.value = 'ru'
    await vi.waitFor(() => expect(release).toBeTypeOf('function'))
    await i18n.setLocale('en')
    release({ k: 'ru' })
    await new Promise(resolve => setTimeout(resolve))

    expect([i18n.locale.value, vueI18n.locale.value]).toEqual(['en', 'en'])
  })

  it('перед PersistencePlugin не мешает восстановить сохранённую локаль', async () => {
    const stored = new Map([['fint-i18n-locale', 'ru']])
    const storage = {
      getItem: (key: string) => stored.get(key) ?? null,
      setItem: (key: string, value: string) => { stored.set(key, value) },
    } as Storage
    const vueI18n = { locale: ref('en'), t: (key: string) => key }

    const i18n = createFintI18n({
      locale: 'en',
      plugins: [
        new BridgePlugin({ i18n: vueI18n }),
        new PersistencePlugin({ storage, allowedLocales: ['en', 'ru'], syncTabs: false }),
      ],
    })

    expect([i18n.locale.value, vueI18n.locale.value, stored.get('fint-i18n-locale')]).toEqual(['ru', 'ru', 'ru'])
  })
})

describe('BridgePlugin: запасной перевод fint-i18n и vue-i18n', () => {
  const dictionaries: Record<string, Record<string, string>> = {
    ru: { 'a.vue': 'vue ru', 'a.both': 'vue ru' },
    en: { 'a.vue': 'vue en', 'a.both': 'vue en', 'a.fint': 'vue en', 'a.none': 'vue en' },
  }

  /** Как у vue-i18n: `t()` смотрит и в запасную локаль, `te()` с локалью — только в неё. */
  function setup(options: { priority?: 'fint' | 'vue-i18n', locale?: string, te?: boolean } = {}) {
    const { priority, locale = 'ru', te = true } = options
    const target = {
      locale: ref(locale),
      t: vi.fn((key: string) => dictionaries[target.locale.value.slice(0, 2)]?.[key] ?? dictionaries.en[key] ?? key),
      ...(te && { te: (key: string, tag?: string) => key in (dictionaries[tag!] ?? {}) }),
    }
    const i18n = createFintI18n({ locale, fallbackLocale: 'en', plugins: [new BridgePlugin({ i18n: target, priority })] })
    i18n.mergeMessages(locale, 'a', { both: 'fint ru', fint: 'fint ru' })
    i18n.mergeMessages('en', 'a', { vue: 'fint en', both: 'fint en', fint: 'fint en', none: 'fint en' })

    return { i18n, target }
  }

  it.each([
    ['fint', { vue: 'vue ru', both: 'fint ru', fint: 'fint ru', none: 'fint en' }],
    ['vue-i18n', { vue: 'vue ru', both: 'vue ru', fint: 'fint ru', none: 'vue en' }],
  ] as const)('priority: %s', (priority, expected) => {
    const { i18n } = setup({ priority })

    expect(Object.fromEntries(Object.keys(expected).map(key => [key, i18n.t(`a.${key}`)]))).toEqual(expected)
  })

  it('словарь базового языка годится и для региона', () => {
    expect(setup({ locale: 'ru-RU' }).i18n.t('a.vue')).toBe('vue ru')
  })

  it('не спрашивает t() о том, чего на текущем языке нет: vue-i18n предупредил бы на каждом рендере', () => {
    const { i18n, target } = setup()

    i18n.t('a.none')

    expect(target.t).not.toHaveBeenCalled()
  })

  it('onFallback молчит, когда перевод на текущем языке дал vue-i18n', () => {
    const { i18n } = setup()
    const onFallback = vi.fn()
    i18n.hooks.on('onFallback', onFallback)

    i18n.t('a.vue')
    expect(onFallback).not.toHaveBeenCalled()

    i18n.t('a.none')
    expect(onFallback).toHaveBeenCalledTimes(1)
  })

  it('priority: vue-i18n — перевод fint на текущем языке отдаётся без запроса к t() и не считается запасным', () => {
    const { i18n, target } = setup({ priority: 'vue-i18n', locale: 'ru-RU' })
    const onFallback = vi.fn()
    i18n.hooks.on('onFallback', onFallback)

    expect(i18n.t('a.fint')).toBe('fint ru')
    expect(target.t).not.toHaveBeenCalled()
    expect(onFallback).not.toHaveBeenCalled()
  })

  it('priority: vue-i18n без te() верит ответу t(): запасной перевод от своего не отличить', () => {
    expect(setup({ priority: 'vue-i18n', te: false }).i18n.t('a.fint')).toBe('vue en')
  })

  it('без te() верит ответу t()', () => {
    expect(setup({ te: false }).i18n.t('a.vue')).toBe('vue ru')
  })
})

describe('типы моста', () => {
  it('принимают te(), чья локаль сужена до ключей messages, — так её объявляет vue-i18n', () => {
    const target = {
      locale: ref('en'),
      t: (key: string) => key,
      te: (key: string, locale?: 'en' | 'ru') => key === 'a' && locale === 'ru',
    }
    const options: BridgeOptions = { i18n: { global: target } }

    expect(createFintI18n({ locale: 'en', plugins: [new BridgePlugin(options)] }).t('a')).toBe('a')
  })

  it('принимают локаль, которую vue-i18n выводит из messages: Record<string, any>', () => {
    const locale = ref('ru') as unknown as WritableComputedRef<string | Ref<string>>
    const options: BridgeOptions = { i18n: { locale, t: (key: string) => key } }

    expect(createFintI18n({ locale: 'en', plugins: [new BridgePlugin(options)] }).locale.value).toBe('ru')
  })
})
