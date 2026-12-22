/**
 * @vitest-environment jsdom
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { mount } from '@vue/test-utils'
import { defineComponent, h, nextTick } from 'vue'
import { createFintI18n } from '../../core'
import { installI18n } from '../../vue'
import { BRIDGE_KEY, createDevtools, mountDevtoolsOverlay } from '../index'

const HOST_ID = 'fint-i18n-devtools'

function shadowText(): string {
  return document.getElementById(HOST_ID)?.shadowRoot?.textContent ?? ''
}

function clickButton(match: (button: HTMLButtonElement) => boolean): void {
  const buttons = [...document.getElementById(HOST_ID)!.shadowRoot!.querySelectorAll('button')]
  const target = buttons.find(button => match(button))

  if (!target) throw new Error('кнопка не найдена в панели')
  target.click()
}

/** Панель пересчитывается в микрозадаче, поэтому ждём её, а не только рендер. */
async function settle() {
  await Promise.resolve()
  await nextTick()
}

afterEach(() => {
  document.getElementById(HOST_ID)?.remove()
  delete (window as any)[BRIDGE_KEY]
})

describe('оверлей', () => {
  it('показывает загруженный блок со счётчиком использований', async () => {
    const devtools = createDevtools()
    const i18n = createFintI18n({
      locale: 'en',
      plugins: [devtools],
      loaders: { en: { auth: async () => ({ login: 'Sign in' }) } },
    })

    const unmount = await mountDevtoolsOverlay(devtools, { locale: 'en' })

    i18n.registerUsage('auth')
    i18n.registerUsage('auth')
    await i18n.loadBlock('auth')
    await settle()

    const text = shadowText()
    expect(text).toContain('auth')
    expect(text).toContain('loaded')
    // Счётчик использований — это то, чего нет ни в одном публичном методе.
    expect(text).toMatch(/auth[\s\S]*en[\s\S]*loaded[\s\S]*2/)

    unmount()
  })

  it('живёт в Shadow DOM и не оставляет следов после размонтирования', async () => {
    const devtools = createDevtools()
    createFintI18n({ locale: 'en', plugins: [devtools] })

    const unmount = await mountDevtoolsOverlay(devtools, { locale: 'en' })

    const host = document.getElementById(HOST_ID)
    expect(host).not.toBeNull()
    expect(host!.shadowRoot).not.toBeNull()
    // Стили уезжают в теневой корень, а не в документ.
    expect(document.head.querySelector('style')).toBeNull()

    unmount()
    expect(document.getElementById(HOST_ID)).toBeNull()
  })

  it('снимает подписку на ленту при размонтировании', async () => {
    const devtools = createDevtools()
    const i18n = createFintI18n({ locale: 'en', plugins: [devtools] })

    const stops: ReturnType<typeof vi.fn>[] = []
    const subscribe = devtools.subscribe
    devtools.subscribe = (listener) => {
      const stop = vi.fn(subscribe(listener))
      stops.push(stop)
      return stop
    }

    const unmount = await mountDevtoolsOverlay(devtools, { locale: 'en' })
    expect(stops).toHaveLength(1)

    unmount()
    expect(stops[0]).toHaveBeenCalledTimes(1)

    // Подписки нет — событие после размонтирования панель не воскрешает.
    i18n.mergeMessages('en', 'common', { k: 'v' })
    await settle()
    expect(document.getElementById(HOST_ID)).toBeNull()
  })

  it('переключается горячей клавишей', async () => {
    const devtools = createDevtools()
    createFintI18n({ locale: 'en', plugins: [devtools] })

    const unmount = await mountDevtoolsOverlay(devtools, { collapsed: true, locale: 'en' })
    await settle()

    expect(shadowText()).not.toContain('dictionary')

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'i', altKey: true }))
    await settle()

    expect(shadowText()).toContain('dictionary')

    unmount()
  })

  it('показывает промахи и фолбэки со счётчиками', async () => {
    const devtools = createDevtools()
    const i18n = createFintI18n({ locale: 'ru', fallbackLocale: 'en', plugins: [devtools] })
    i18n.mergeMessages('en', 'common', { only: 'English only' })

    const unmount = await mountDevtoolsOverlay(devtools, { locale: 'en' })

    i18n.t('common.only')
    i18n.t('common.only')
    i18n.t('common.gone')
    await settle()

    document.getElementById(HOST_ID)!.shadowRoot!
      .querySelectorAll('button')
      .forEach((button) => { if (button.textContent?.startsWith('missing')) button.click() })
    await settle()

    const text = shadowText()
    expect(text).toContain('common.only')
    expect(text).toContain('from en')
    expect(text).toContain('common.gone')

    unmount()
  })

  it('переключает режим кнопкой в шапке и перерисовывает страницу', async () => {
    const devtools = createDevtools()
    const i18n = createFintI18n({ locale: 'en', plugins: [devtools] })
    i18n.mergeMessages('en', 'common', { hello: 'Hello' })

    const Page = defineComponent({ setup: () => () => h('span', i18n.t('common.hello')) })
    const page = mount(Page, { global: { plugins: [{ install: (app: any) => installI18n(app, i18n) }] } })
    expect(page.text()).toBe('Hello')

    const unmount = await mountDevtoolsOverlay(devtools, { locale: 'en' })
    await settle()

    clickButton(button => button.textContent?.trim() === 'keys')
    await settle()

    expect(page.text()).toBe('common.hello')
    expect(devtools.mode).toBe('keys')

    clickButton(button => button.textContent?.trim() === 'off')
    await settle()

    expect(page.text()).toBe('Hello')

    unmount()
    page.unmount()
  })

  it('правит перевод прямо в таблице словаря', async () => {
    const devtools = createDevtools()
    const i18n = createFintI18n({ locale: 'en', plugins: [devtools] })
    i18n.mergeMessages('en', 'common', { hello: 'Hello' })

    const unmount = await mountDevtoolsOverlay(devtools, { locale: 'en' })
    clickButton(button => button.textContent?.startsWith('dictionary') ?? false)
    await settle()

    const input = document.getElementById(HOST_ID)!.shadowRoot!.querySelector('input.edit') as HTMLInputElement
    expect(input.value).toBe('Hello')

    input.value = 'Edited'
    input.dispatchEvent(new Event('change'))
    await settle()

    expect(i18n.t('common.hello')).toBe('Edited')

    unmount()
  })

  it('перезагружает блок кнопкой в строке', async () => {
    let payload = 'Hello'
    const loader = vi.fn(async () => ({ hello: payload }))
    const devtools = createDevtools()
    const i18n = createFintI18n({ locale: 'en', plugins: [devtools], loaders: { en: { common: loader } } })

    await i18n.loadBlock('common')
    const unmount = await mountDevtoolsOverlay(devtools, { locale: 'en' })
    await settle()

    payload = 'Reloaded'
    clickButton(button => button.getAttribute('title') === 'Reload')
    await settle()
    await settle()

    expect(loader).toHaveBeenCalledTimes(2)
    expect(i18n.t('common.hello')).toBe('Reloaded')

    unmount()
  })

  it('включает сбор метрик только на время открытой вкладки', async () => {
    const devtools = createDevtools()
    const i18n = createFintI18n({ locale: 'en', plugins: [devtools] })
    i18n.mergeMessages('en', 'common', { hello: 'Hello' })

    const unmount = await mountDevtoolsOverlay(devtools, { locale: 'en' })
    await settle()

    expect(i18n.hooks.has('onTranslate')).toBe(false)

    clickButton(button => button.textContent?.startsWith('metrics') ?? false)
    await settle()

    expect(i18n.hooks.has('onTranslate')).toBe(true)
    expect(shadowText()).toContain('costs about 17%')

    i18n.t('common.hello')
    i18n.t('common.hello')

    // Счётчики растут без событий ленты — панель их опрашивает, а не ждёт.
    await new Promise(resolve => setTimeout(resolve, 700))
    await settle()
    expect(shadowText()).toContain('common.hello')

    // Ушли с вкладки — подписка снимается сама.
    clickButton(button => button.textContent?.startsWith('blocks') ?? false)
    await settle()
    expect(i18n.hooks.has('onTranslate')).toBe(false)

    unmount()
  })

  it('размонтирование с открытой вкладкой метрик тоже снимает сбор', async () => {
    const devtools = createDevtools()
    const i18n = createFintI18n({ locale: 'en', plugins: [devtools] })

    const unmount = await mountDevtoolsOverlay(devtools, { locale: 'en' })
    await settle()
    clickButton(button => button.textContent?.startsWith('metrics') ?? false)
    await settle()
    expect(i18n.hooks.has('onTranslate')).toBe(true)

    unmount()
    expect(i18n.hooks.has('onTranslate')).toBe(false)
  })

  it('размонтируется и после dispose() с открытой вкладкой метрик', async () => {
    const devtools = createDevtools()
    const i18n = createFintI18n({ locale: 'en', plugins: [devtools] })

    const unmount = await mountDevtoolsOverlay(devtools, { locale: 'en' })
    await settle()
    clickButton(button => button.textContent?.startsWith('metrics') ?? false)
    await settle()

    i18n.dispose()
    await settle()
    unmount()

    expect(document.getElementById(HOST_ID)).toBeNull()
  })

  it('горячая клавиша не срабатывает на другую букву латинской раскладки', async () => {
    const devtools = createDevtools()
    createFintI18n({ locale: 'en', plugins: [devtools] })

    const unmount = await mountDevtoolsOverlay(devtools, { collapsed: true, locale: 'en' })
    // Dvorak: на физической `KeyI` стоит `c`.
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'c', code: 'KeyI', altKey: true }))
    await settle()

    expect(shadowText()).not.toContain('dictionary')
    unmount()
  })

  it('запускает и останавливает симуляцию кнопкой', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const devtools = createDevtools()
    const i18n = createFintI18n({
      locale: 'en',
      plugins: [devtools],
      loaders: { en: { common: async () => ({ hello: 'Hello' }) } },
    })

    const unmount = await mountDevtoolsOverlay(devtools, { locale: 'en' })
    await settle()

    const shadow = document.getElementById(HOST_ID)!.shadowRoot!
    const fail = [...shadow.querySelectorAll('input.num')][1] as HTMLInputElement
    fail.value = '100'
    fail.dispatchEvent(new Event('input'))
    await settle()

    clickButton(button => button.textContent?.trim() === 'start')
    await settle()

    expect(devtools.simulator.active).toBe(true)
    expect(shadowText()).toContain('on purpose')
    await expect(i18n.loadBlock('common')).rejects.toThrow('simulated failure')

    clickButton(button => button.textContent?.trim() === 'stop')
    await settle()

    expect(devtools.simulator.active).toBe(false)
    expect(shadowText()).not.toContain('on purpose')
    await i18n.loadBlock('common')
    expect(i18n.t('common.hello')).toBe('Hello')

    error.mockRestore()
    unmount()
  })

  it('кнопка симуляции показывает состояние симулятора, а не своё', async () => {
    const devtools = createDevtools()
    createFintI18n({ locale: 'en', plugins: [devtools], loaders: { en: { common: async () => ({ k: 'v' }) } } })

    // Симуляцию включили мимо панели — например, из консоли или до её монтирования.
    devtools.simulator.start({ failureRate: 1 })

    const unmount = await mountDevtoolsOverlay(devtools, { locale: 'en' })
    await settle()

    const stop = [...document.getElementById(HOST_ID)!.shadowRoot!.querySelectorAll('button')]
      .find(button => button.textContent?.trim() === 'stop')
    expect(stop).toBeDefined()

    devtools.simulator.stop()
    unmount()
  })

  it('свёрнутая панель не держит подписку метрик, развёрнутая — возобновляет', async () => {
    const devtools = createDevtools()
    const i18n = createFintI18n({ locale: 'en', plugins: [devtools] })
    const unmount = await mountDevtoolsOverlay(devtools, { locale: 'en' })
    const hotkey = () => window.dispatchEvent(new KeyboardEvent('keydown', { altKey: true, key: 'i', code: 'KeyI' }))

    clickButton(button => button.textContent.trim().startsWith('metrics'))
    await settle()
    clickButton(button => button.textContent.trim() === '1/10')
    expect(i18n.hooks.has('onTranslate')).toBe(true)

    hotkey()
    expect(i18n.hooks.has('onTranslate')).toBe(false)

    hotkey()
    expect(i18n.hooks.has('onTranslate')).toBe(true)
    expect(devtools.metrics.snapshot().sampling).toBe(10)

    unmount()
    expect(i18n.hooks.has('onTranslate')).toBe(false)
  })

  it.each([
    ['macOS: Alt превращает букву в мёртвую клавишу', 'Dead'],
    ['кириллическая раскладка', 'ш'],
  ])('хоткей срабатывает по физической клавише — %s', async (_, key) => {
    const devtools = createDevtools()
    createFintI18n({ locale: 'en', plugins: [devtools] })
    const unmount = await mountDevtoolsOverlay(devtools, { locale: 'en', collapsed: true })

    window.dispatchEvent(new KeyboardEvent('keydown', { altKey: true, key, code: 'KeyI' }))
    await settle()

    expect(document.getElementById(HOST_ID)!.shadowRoot!.querySelector('.panel')).not.toBeNull()
    unmount()
  })

  it('без document возвращает пустое размонтирование', async () => {
    const devtools = createDevtools()
    createFintI18n({ locale: 'en', plugins: [devtools] })

    const original = globalThis.document
    // @ts-expect-error проверяем ветку для сервера
    delete globalThis.document

    const unmount = await mountDevtoolsOverlay(devtools, { locale: 'en' })
    expect(() => unmount()).not.toThrow()

    globalThis.document = original
  })
})

describe('оверлей: то, ради чего панель держат открытой', () => {
  const shadow = () => document.getElementById(HOST_ID)!.shadowRoot!
  const cell = () => shadow().querySelector<HTMLInputElement>('input.edit')!
  const macrotask = () => new Promise(resolve => setTimeout(resolve))

  async function openDictionary(devtools: ReturnType<typeof createDevtools>) {
    const unmount = await mountDevtoolsOverlay(devtools, { locale: 'en', storage: false })
    await settle()
    clickButton(button => button.textContent.trim().startsWith('dictionary'))
    await settle()
    return unmount
  }

  it('свёрнутый значок следит за локалью и числом упавших блоков', async () => {
    const devtools = createDevtools()
    const i18n = createFintI18n({
      locale: 'en',
      plugins: [devtools],
      loaders: { en: { auth: async () => { throw new Error('offline') } }, ru: {} },
    })
    i18n.hooks.on('onError', () => {})
    const unmount = await mountDevtoolsOverlay(devtools, { locale: 'en', collapsed: true })
    const badge = () => [...shadow().querySelectorAll('.badge > *')].map(node => node.textContent)

    await settle()
    expect(badge()).toEqual(['i18n', 'en'])

    await i18n.loadBlock('auth').catch(() => {})
    await i18n.setLocale('ru')
    await settle()
    expect(badge()).toEqual(['i18n', 'ru', '1'])

    unmount()
  })

  it('вкладка, которую ещё не считали, не выдаёт это за ноль', async () => {
    const devtools = createDevtools()
    createFintI18n({ locale: 'en', plugins: [devtools] }).mergeMessages('en', 'common', { hello: 'Hello' })
    const unmount = await mountDevtoolsOverlay(devtools, { locale: 'en', storage: false })
    const count = (name: string) => [...shadow().querySelectorAll('button')]
      .find(button => button.textContent.trim().startsWith(name))!.querySelector('sup')?.textContent
    await settle()

    expect([count('missing'), count('dictionary'), count('metrics')]).toEqual(['0', undefined, undefined])

    clickButton(button => button.textContent.trim().startsWith('dictionary'))
    await settle()
    expect(count('dictionary')).toBe('1')
    unmount()
  })

  it('событие ленты не стирает набираемое в ячейке', async () => {
    const devtools = createDevtools()
    const i18n = createFintI18n({ locale: 'en', plugins: [devtools], loaders: { en: { a: async () => ({ z: 'z' }) } } })
    i18n.mergeMessages('en', 'common', { hello: 'Hello' })
    const unmount = await openDictionary(devtools)
    const row = () => [...shadow().querySelectorAll('tr')].find(tr => tr.textContent.includes('common.hello'))!

    const input = row().querySelector('input')!
    input.value = 'Hello wor'
    input.dispatchEvent(new Event('input'))
    await i18n.loadBlock('a')
    await settle()

    expect(shadow().textContent).toContain('a.z')
    expect(row().querySelector('input')!.value).toBe('Hello wor')
    unmount()
  })

  it('словарь региона виден, хотя отдельной локалью он не считается', async () => {
    const devtools = createDevtools()
    const i18n = createFintI18n({ locale: 'ru-RU', plugins: [devtools], loaders: { ru: { a: async () => ({ k: 'Т' }) } } })
    await i18n.loadBlock('a')
    const unmount = await openDictionary(devtools)

    expect([...shadow().querySelectorAll('.body th')].map(th => th.textContent)).toEqual(['key', 'ru', 'ru-RU'])
    unmount()
  })

  it('после Enter фокус остаётся в ячейке', async () => {
    const devtools = createDevtools()
    createFintI18n({ locale: 'en', plugins: [devtools] }).mergeMessages('en', 'common', { hello: 'Hello' })
    const unmount = await openDictionary(devtools)

    cell().focus()
    cell().value = 'Bye'
    cell().dispatchEvent(new Event('change'))
    await settle()

    expect(shadow().activeElement).toBe(cell())
    expect(cell().value).toBe('Bye')
    unmount()
  })

  it('ячейка показывает правку, пришедшую не из неё', async () => {
    const devtools = createDevtools()
    const i18n = createFintI18n({ locale: 'en', plugins: [devtools] })
    i18n.mergeMessages('en', 'common', { hello: 'Hello' })
    const unmount = await openDictionary(devtools)

    cell().value = 'typed'
    cell().dispatchEvent(new Event('change'))
    await settle()
    i18n.mergeMessages('en', 'common', { hello: 'merged' })
    await settle()

    expect(cell().value).toBe('merged')
    unmount()
  })

  it.each([
    ['отказ', { ok: false, error: 'refused' }, 'refused'],
    ['успех', { ok: true, written: ['en/common.json'] }, 'wrote 1 file'],
  ])('итог записи на диск виден во вкладке словаря — %s', async (_, answer, message) => {
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init?: RequestInit) =>
      new Response(JSON.stringify(init?.method === 'POST' ? answer : { ok: true }))))

    try {
      const devtools = createDevtools()
      createFintI18n({ locale: 'en', plugins: [devtools] }).mergeMessages('en', 'common', { hello: 'Hello' })
      const unmount = await openDictionary(devtools)
      await macrotask()

      cell().value = 'Bye'
      cell().dispatchEvent(new Event('change'))
      await macrotask()

      expect(shadow().querySelector('.body')!.textContent).toContain(message)
      unmount()
    }
    finally {
      vi.unstubAllGlobals()
    }
  })

  it('отказ действия из панели не становится unhandledRejection', async () => {
    const unhandled = vi.fn()
    process.on('unhandledRejection', unhandled)

    let offline = false
    const devtools = createDevtools()
    const i18n = createFintI18n({
      locale: 'en',
      plugins: [devtools],
      loaders: { en: { auth: async () => {
        if (offline) throw new Error('offline')
        return { login: 'Sign in' }
      } } },
    })
    i18n.hooks.on('onError', () => {})
    const unmount = await mountDevtoolsOverlay(devtools, { locale: 'en' })
    await i18n.loadBlock('auth')
    await settle()

    offline = true
    clickButton(button => button.title === 'Reload')
    await macrotask()
    await settle()

    expect(shadowText()).toContain('offline')
    expect(unhandled).not.toHaveBeenCalled()

    process.off('unhandledRejection', unhandled)
    unmount()
  })

  it('автозаполнение Chrome шлёт keydown без key — хоткей это переживает', async () => {
    const thrown = vi.fn((event: ErrorEvent) => event.preventDefault())
    window.addEventListener('error', thrown)
    const devtools = createDevtools()
    createFintI18n({ locale: 'en', plugins: [devtools] })
    const unmount = await mountDevtoolsOverlay(devtools, { locale: 'en' })

    window.dispatchEvent(new Event('keydown'))

    expect(thrown).not.toHaveBeenCalled()
    window.removeEventListener('error', thrown)
    unmount()
  })
})
