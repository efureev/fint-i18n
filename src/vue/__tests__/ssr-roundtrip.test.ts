import { createSSRApp, defineComponent, h, resolveDirective, Suspense, withDirectives } from 'vue'
import { renderToString } from 'vue/server-renderer'
import { describe, expect, it, vi } from 'vitest'
import { createFintI18n } from '../../core/instance'
import { getSSRState, hydrate } from '../../core/ssr'
import { PersistencePlugin } from '../../plugins/persistence'
import { installI18n } from '../plugin'
import { useI18nScope, useI18nScopeSync } from '../scope'

const loaders = {
  en: {
    auth: async () => ({ title: 'Sign in', greeting: 'Hi, {name}!' }),
    cart: async () => ({ items: { one: '{n} item', other: '{n} items' } }),
  },
  ru: {
    auth: async () => ({ title: 'Вход', greeting: 'Привет, {name}!' }),
    cart: async () => ({ items: { one: '{n} товар', few: '{n} товара', many: '{n} товаров', other: '{n} товара' } }),
  },
}

const Page = defineComponent({
  async setup() {
    const { t } = await useI18nScope(['auth', 'cart'])
    return () => h('div', [
      h('h1', t('auth.title')),
      h('p', t('auth.greeting', { name: 'Alex' })),
      h('span', t('cart.items', { n: 5 })),
    ])
  },
})

async function renderOnServer(locale: string) {
  const i18n = createFintI18n({ locale, loaders })
  const app = createSSRApp({ setup: () => () => h(Page) })
  installI18n(app, i18n)

  const html = await renderToString(app)
  // Ровно так состояние доедет до клиента: через JSON в разметке.
  const payload = JSON.parse(JSON.stringify(getSSRState(i18n)))

  return { html, payload }
}

describe('SSR round trip', () => {
  it('renders on the server and needs no loader on the client', async () => {
    const { html, payload } = await renderOnServer('ru')

    expect(html).toContain('Вход')
    expect(html).toContain('Привет, Alex!')
    expect(html).toContain('5 товаров')

    const clientLoaders = {
      ru: {
        auth: vi.fn(async () => ({ title: 'должен остаться невызванным' })),
        cart: vi.fn(async () => ({ items: { other: 'то же' } })),
      },
    }
    const client = createFintI18n({ locale: 'ru', loaders: clientLoaders })
    hydrate(client, payload)

    // Скоуп на клиенте запрашивает те же блоки — они уже помечены загруженными.
    await client.loadBlock('auth')
    await client.loadBlock('cart')

    expect(clientLoaders.ru.auth).not.toHaveBeenCalled()
    expect(clientLoaders.ru.cart).not.toHaveBeenCalled()
    expect(client.t('auth.title')).toBe('Вход')
    expect(client.t('cart.items', { n: 5 })).toBe('5 товаров')
  })

  it('produces the same markup on the client after hydration', async () => {
    const { html, payload } = await renderOnServer('ru')

    const client = createFintI18n({ locale: 'ru', loaders })
    hydrate(client, payload)

    const clientApp = createSSRApp({ setup: () => () => h(Page) })
    installI18n(clientApp, client)
    const clientHtml = await renderToString(clientApp)

    expect(clientHtml).toBe(html)
  })

  it('keeps parallel requests isolated', async () => {
    const [en, ru] = await Promise.all([renderOnServer('en'), renderOnServer('ru')])

    expect(en.html).toContain('Sign in')
    expect(ru.html).toContain('Вход')
    expect(Object.keys(en.payload.messages)).toEqual(['en'])
    expect(Object.keys(ru.payload.messages)).toEqual(['ru'])
  })

  it('carries only the locale that was rendered', async () => {
    const { payload } = await renderOnServer('en')

    expect(payload.messages.ru).toBeUndefined()
    expect(payload.blocks.en.sort()).toEqual(['auth', 'cart'])
  })

  it('renders v-t on the server through getSSRProps', async () => {
    const i18n = createFintI18n({ locale: 'ru', loaders })
    await i18n.loadBlock('auth')

    const Component = defineComponent({
      setup: () => () => withDirectives(h('span'), [[resolveDirective('t')!, 'auth.title']]),
    })
    const app = createSSRApp({ setup: () => () => h(Component) })
    installI18n(app, i18n)

    const html = await renderToString(app)

    expect(html).toContain('Вход')
  })
})

describe('useI18nScopeSync on both sides', () => {
  const Sync = defineComponent({
    setup() {
      const { t, ready } = useI18nScopeSync('auth')
      return () => h('div', ready.value ? t('auth.title') : 'loading')
    },
  })

  it('the server waits for the block, and the client starts ready', async () => {
    const server = createFintI18n({ locale: 'ru', loaders })
    const serverApp = createSSRApp(Sync)
    installI18n(serverApp, server)
    const html = await renderToString(serverApp)
    expect(html).toContain('Вход')

    const client = createFintI18n({ locale: 'ru', loaders })
    hydrate(client, JSON.parse(JSON.stringify(getSSRState(server))))
    const root = document.createElement('div')
    root.innerHTML = html
    const complaints = [vi.spyOn(console, 'warn'), vi.spyOn(console, 'error')]
    complaints.forEach(spy => spy.mockImplementation(() => {}))
    const clientApp = createSSRApp(Sync)
    installI18n(clientApp, client)
    clientApp.mount(root)

    expect(root.innerHTML).toContain('Вход')
    for (const spy of complaints) {
      expect(spy).not.toHaveBeenCalled()
      spy.mockRestore()
    }
    clientApp.unmount()
  })
})

describe('docs: ssr → contract and limits', () => {
  // Ограничение компилятора Vue: содержимое элемента он выводит, не спрашивая
  // директиву. Документация обещает ровно это — изменится поведение, изменится и она.
  it.each([
    [`<span v-t="'a.b'"></span>`, 'Translated'],
    [`<span v-t="'a.b'">Loading</span>`, 'Loading'],
  ])('%s is sent as "%s"', async (template, text) => {
    const i18n = createFintI18n({ locale: 'en' })
    i18n.mergeMessages('en', 'a', { b: 'Translated' })
    const app = createSSRApp({ template })
    installI18n(app, i18n)

    expect(await renderToString(app)).toBe(`<span>${text}</span>`)
  })

  it('PersistencePlugin added after mounting applies the saved locale without a mismatch', async () => {
    const server = createFintI18n({ locale: 'en', loaders })
    const serverApp = createSSRApp({ setup: () => () => h(Suspense, null, { default: () => h(Page) }) })
    installI18n(serverApp, server)
    const root = document.createElement('div')
    root.innerHTML = await renderToString(serverApp)

    const client = createFintI18n({ locale: 'en', loaders })
    hydrate(client, JSON.parse(JSON.stringify(getSSRState(server))))
    const complaints = [vi.spyOn(console, 'warn'), vi.spyOn(console, 'error')]
    complaints.forEach(spy => spy.mockImplementation(() => {}))
    const clientApp = createSSRApp({ setup: () => () => h(Suspense, null, { default: () => h(Page) }) })
    installI18n(clientApp, client)
    clientApp.mount(root)
    await new Promise(resolve => setTimeout(resolve))

    const storage = { getItem: () => 'ru', setItem: () => {} } as unknown as Storage
    new PersistencePlugin({ storage }).install(client)
    await vi.waitFor(() => expect(root.textContent).toContain('Вход'))

    for (const spy of complaints) {
      expect(spy.mock.calls.filter(([text]) => String(text).includes('ydration'))).toEqual([])
      spy.mockRestore()
    }
    clientApp.unmount()
    client.dispose()
  })
})

describe('useI18nScopeSync: what the server cannot hand over', () => {
  const State = (blocks: string) => defineComponent({
    setup() {
      const { t, ready, error } = useI18nScopeSync(blocks)
      return () => h('div', error.value ? 'failed' : ready.value ? t('w.a.t') : 'loading')
    },
  })
  const wA = { 'w.a': async () => ({ t: 'Text' }) }
  const offline = { 'w.a': async () => { throw new Error('offline') } }

  it.each<[string, { blocks?: string, server?: any, client?: any, options?: any, merged?: boolean, html: string }]>([
    ['a pattern', { blocks: 'w.*', html: 'Text' }],
    ['a block that failed on the server', { server: { en: offline }, html: 'loading' }],
    ['a block only the fallback locale has', {
      server: { en: wA, ru: {} },
      client: { en: wA, ru: {} },
      options: { locale: 'ru', fallbackLocale: 'en', preloadFallback: true },
      html: 'loading',
    }],
    ['a block without a loader', { server: {}, client: {}, merged: true, html: 'loading' }],
  ])('%s: the first client render repeats the markup', async (_, scenario) => {
    const { blocks = 'w.a', server = { en: wA }, client = server.en === offline ? { en: wA } : server } = scenario
    const complaints = [vi.spyOn(console, 'warn'), vi.spyOn(console, 'error')]
    complaints.forEach(spy => spy.mockImplementation(() => {}))
    const make = (from: any) => {
      const i18n = createFintI18n({ locale: 'en', loaders: from, ...scenario.options })
      if (scenario.merged) i18n.mergeMessages('en', 'w.a', { t: 'Text' })
      const app = createSSRApp(State(blocks))
      installI18n(app, i18n)
      return { i18n, app }
    }

    const onServer = make(server)
    const html = await renderToString(onServer.app)
    const root = document.createElement('div')
    root.innerHTML = html

    const onClient = make(client)
    hydrate(onClient.i18n, JSON.parse(JSON.stringify(getSSRState(onServer.i18n))))
    onClient.app.mount(root)

    expect(html).toBe(`<div>${scenario.html}</div>`)
    expect(root.innerHTML).toBe(html)
    expect(complaints.flatMap(spy => spy.mock.calls).filter(([text]) => String(text).includes('ydration'))).toEqual([])
    await vi.waitFor(() => expect(root.textContent).toBe('Text'))

    complaints.forEach(spy => spy.mockRestore())
    onClient.app.unmount()
  })
})
