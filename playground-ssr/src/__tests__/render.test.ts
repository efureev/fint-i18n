import { flushPromises, mount } from '@vue/test-utils'
import { h, Suspense } from 'vue'
import { describe, expect, it, vi } from 'vitest'
import { hydrate } from '@feugene/fint-i18n/core'
import { installI18n } from '@feugene/fint-i18n/vue'
import { APP_CONTEXT } from '../context'
import Page from '../Page.vue'
import { render } from '../entry-server'
import { createI18n } from '../i18n'

function parsePayload(payload: string) {
  // Сервер экранирует `<`; JSON.parse понимает < как обычный символ.
  return JSON.parse(payload) as {
    i18n: { messages: Record<string, any>, blocks: Record<string, string[]> }
    app: {
      renderedAt: string
      hydrated: boolean
      serverCalls: string[]
      locale: string
      localeSource: string
      acceptLanguage: string
    }
  }
}

describe('SSR playground: server render', () => {
  it('renders russian plural forms on the server', async () => {
    const { html } = await render('/?locale=ru')

    expect(html).toContain('SSR-витрина')
    expect(html).toContain('Отрисовано на сервере для Eugene')
    // 5 → категория `many`
    expect(html).toContain('5 товаров')
  })

  it('renders english forms for the english locale', async () => {
    const { html } = await render('/?locale=en')

    expect(html).toContain('SSR playground')
    expect(html).toContain('5 items')
  })

  it('falls back to english for an unknown locale', async () => {
    const { locale, html } = await render('/?locale=klingon')

    expect(locale).toBe('en')
    expect(html).toContain('SSR playground')
  })

  it('renders a string containing a pipe whole', async () => {
    const { html } = await render('/?locale=ru')

    expect(html).toContain('Имя | Почта | Роль')
  })

  it('loads every block the page needs, and only those', async () => {
    const { payload } = await render('/?locale=ru')
    const state = parsePayload(payload)

    expect(state.app.serverCalls.sort()).toEqual(['ru:cart', 'ru:common', 'ru:stats'])
    expect(state.i18n.blocks.ru.sort()).toEqual(['cart', 'common', 'stats'])
  })

  it('leaves the deferred block out: the server never rendered its component', async () => {
    const { html, payload } = await render('/?locale=ru')
    const state = parsePayload(payload)

    expect(state.app.serverCalls).not.toContain('ru:promo')
    expect(state.i18n.blocks.ru).not.toContain('promo')
    expect(state.i18n.messages.ru.promo).toBeUndefined()
    expect(html).not.toContain('Отложенная секция')
  })

  it('carries only the rendered locale', async () => {
    const { payload } = await render('/?locale=ru')
    const state = parsePayload(payload)

    expect(Object.keys(state.i18n.messages)).toEqual(['ru'])
  })

  it('escapes `<` so a translation cannot close the script tag', async () => {
    const { payload } = await render('/?locale=ru')

    expect(payload).not.toContain('<')
  })

  it('survives dispose(): the snapshot is taken before the instance is released', async () => {
    const { payload } = await render('/?locale=ru')
    const state = parsePayload(payload)

    expect(state.i18n.messages.ru.common.title).toBe('SSR-витрина')
    expect(state.i18n.messages.ru.cart.items.many).toBe('{n} товаров')
  })

  it('keeps parallel renders isolated', async () => {
    const [ru, en] = await Promise.all([render('/?locale=ru'), render('/?locale=en')])

    expect(Object.keys(parsePayload(ru.payload).i18n.messages)).toEqual(['ru'])
    expect(Object.keys(parsePayload(en.payload).i18n.messages)).toEqual(['en'])
    expect(ru.html).toContain('5 товаров')
    expect(en.html).toContain('5 items')
  })
})

describe('SSR playground: locale negotiation', () => {
  it('picks the locale from Accept-Language when no query asks for one', async () => {
    const { locale, localeSource, html } = await render('/', 'ru-RU,ru;q=0.9,en;q=0.8')

    expect(locale).toBe('ru')
    expect(localeSource).toBe('header')
    expect(html).toContain('SSR-витрина')
  })

  it('resolves a regional tag to the base language dictionary', async () => {
    const { locale, html } = await render('/', 'ru-RU')

    expect(locale).toBe('ru')
    expect(html).toContain('5 товаров')
  })

  it('honours q-weights over header order', async () => {
    const { locale } = await render('/', 'en;q=0.2,ru;q=0.9')

    expect(locale).toBe('ru')
  })

  it('lets an explicit ?locale= win over the header', async () => {
    const { locale, localeSource } = await render('/?locale=en', 'ru-RU,ru;q=0.9')

    expect(locale).toBe('en')
    expect(localeSource).toBe('query')
  })

  it('falls back to english when the header matches nothing', async () => {
    const { locale, localeSource } = await render('/', 'pt-BR,es;q=0.8')

    expect(locale).toBe('en')
    expect(localeSource).toBe('default')
  })

  it('falls back to english without a header at all', async () => {
    const { locale, localeSource } = await render('/')

    expect(locale).toBe('en')
    expect(localeSource).toBe('default')
  })

  // Заголовок браузерному JS недоступен — без локали в снимке клиент выбрал бы
  // другую и разошёлся бы с разметкой сервера.
  it('carries the negotiated locale in the payload for the client', async () => {
    const { payload } = await render('/', 'ru-RU,ru;q=0.9')
    const state = parsePayload(payload)

    expect(state.app.locale).toBe('ru')
    expect(state.app.localeSource).toBe('header')
    expect(state.app.acceptLanguage).toBe('ru-RU,ru;q=0.9')
    expect(Object.keys(state.i18n.messages)).toEqual(['ru'])
  })
})

describe('SSR playground: client hydration', () => {
  it('needs no loader after hydration', async () => {
    const { payload } = await render('/?locale=ru')
    const state = parsePayload(payload)

    const { i18n, stats } = createI18n('ru')
    hydrate(i18n, state.i18n)

    await Promise.all([i18n.loadBlock('common'), i18n.loadBlock('cart'), i18n.loadBlock('stats')])

    expect(stats.calls).toEqual([])
    expect(i18n.t('common.title')).toBe('SSR-витрина')
    expect(i18n.t('cart.items', { n: 5 })).toBe('5 товаров')
  })

  it('fetches the deferred block only when the section asks for it', async () => {
    const { payload } = await render('/?locale=ru')
    const state = parsePayload(payload)

    const { i18n, stats } = createI18n('ru')
    hydrate(i18n, state.i18n)

    // Гидрация покрыла отрисованное сервером — до клика лоадеры молчат.
    await Promise.all([i18n.loadBlock('common'), i18n.loadBlock('cart'), i18n.loadBlock('stats')])
    expect(stats.calls).toEqual([])

    await i18n.loadBlock('promo')

    expect(stats.calls).toEqual(['ru:promo'])
    expect(i18n.t('promo.headline')).toBe('Отложенная секция')
  })

  it('reloads the deferred block on a locale switch while the section is mounted', async () => {
    const { i18n, stats } = createI18n('ru')

    i18n.registerUsage('promo')
    await i18n.loadBlock('promo')
    await i18n.setLocale('en')

    expect(stats.calls).toEqual(['ru:promo', 'en:promo'])
    expect(i18n.t('promo.headline')).toBe('Deferred section')
  })

  it('loads the blocks when hydration is skipped', async () => {
    const { payload } = await render('/?locale=ru&hydrate=0')
    const state = parsePayload(payload)

    expect(state.app.hydrated).toBe(false)

    const { i18n, stats } = createI18n('ru')
    await Promise.all([i18n.loadBlock('common'), i18n.loadBlock('cart'), i18n.loadBlock('stats')])

    expect(stats.calls.sort()).toEqual(['ru:cart', 'ru:common', 'ru:stats'])
  })

  it('reproduces the server output after hydration', async () => {
    const { payload } = await render('/?locale=ru')
    const state = parsePayload(payload)

    const { i18n } = createI18n('ru')
    hydrate(i18n, state.i18n)

    for (const [n, expected] of [[0, 'корзина пуста'], [1, '1 товар'], [3, '3 товара'], [5, '5 товаров']] as const) {
      expect(i18n.t('cart.items', { n })).toBe(expected)
    }
  })
})

describe('SSR playground: language switch', () => {
  it('the button leads there and back again', async () => {
    const { i18n, stats } = createI18n('ru')
    const context = {
      stats,
      serverCalls: [],
      hydrated: true,
      renderedAt: '2026-01-01T00:00:00.000Z',
      localeSource: 'query' as const,
      acceptLanguage: '',
    }
    const wrapper = mount(() => h(Suspense, null, { default: () => h(Page) }), {
      global: {
        plugins: [{ install: app => installI18n(app, i18n) }],
        provide: { [APP_CONTEXT as symbol]: context },
      },
    })
    const press = async () => {
      await vi.dynamicImportSettled()
      await flushPromises()
      await wrapper.get('header button').trigger('click')
      await vi.dynamicImportSettled()
      await flushPromises()
    }

    await press()
    expect(wrapper.get('h1').text()).toBe('SSR playground')
    expect(wrapper.get('header a').attributes('href')).toBe('?locale=ru')

    await press()
    expect(wrapper.get('h1').text()).toBe('SSR-витрина')
    wrapper.unmount()
  })
})
