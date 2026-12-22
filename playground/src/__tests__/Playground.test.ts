/**
 * @vitest-environment jsdom
 */
import { flushPromises, mount } from '@vue/test-utils'
import { nextTick } from 'vue'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createFintI18n } from '@feugene/fint-i18n/core'
import { installI18n } from '@feugene/fint-i18n/vue'
import Playground from '../Playground.vue'
import { loaders } from '../i18n/messages/all'

const mountedWrappers: ReturnType<typeof mount>[] = []

afterEach(() => {
  for (const wrapper of mountedWrappers.splice(0, mountedWrappers.length)) {
    wrapper.unmount()
  }
})

const settleUi = async (cycles = 3) => {
  await vi.dynamicImportSettled()

  for (let index = 0; index < cycles; index++) {
    await flushPromises()
    await nextTick()
  }
}

const mountPlayground = async (locale = 'en') => {
  const i18n = createFintI18n({
    locale,
    fallbackLocale: 'en',
    loaders,
  })

  const wrapper = mount({
    components: { Playground },
    template: '<Suspense><Playground /></Suspense>',
  }, {
    global: {
      plugins: [{
        install: app => installI18n(app, i18n),
      }],
    },
  })

  mountedWrappers.push(wrapper)

  await settleUi()
  return { wrapper }
}

describe('Playground', () => {
  it('renders every section, numbered without gaps', async () => {
    const { wrapper } = await mountPlayground()

    // Незарегистрированный компонент Vue рендерит пустотой и пишет только
    // предупреждение — секция исчезает молча, сборка при этом зелёная.
    const eyebrows = wrapper.findAll('main section')
      .map(section => section.find('p').text().split('.')[0])

    expect(eyebrows).toEqual(Array.from({ length: 15 }, (_, i) => String(i + 1)))
  })

  it('switches locale across the UI and keeps v-t.once static', async () => {
    const { wrapper } = await mountPlayground()

    expect(wrapper.text()).toContain('Welcome, Senior Developer!')
    expect(wrapper.text()).toContain('Reactive `v-t`')
    expect(wrapper.text()).toContain('Static `v-t.once`')

    await wrapper.get('[data-test="locale-ru"]').trigger('click')
    await settleUi()

    expect(wrapper.text()).toContain('Добро пожаловать, Senior Developer!')
    expect(wrapper.text()).toContain('Реактивный `v-t`')
    expect(wrapper.text()).toContain('Switch Language')

    await wrapper.get('[data-test="locale-es"]').trigger('click')
    await settleUi()

    expect(wrapper.text()).toContain('¡Bienvenido, Senior Developer!')
    expect(wrapper.text()).toContain('`v-t` reactiva')
  })

  it('offers every registered locale and marks the active one', async () => {
    const { wrapper } = await mountPlayground()

    // Кнопки строятся из `getAvailableLocales()`, а не из списка в компоненте.
    const buttons = wrapper.findAll('[data-test^="locale-"]')
    expect(buttons.map(button => button.text())).toEqual(['EN', 'RU', 'ES'])

    expect(wrapper.get('[data-test="locale-en"]').attributes('aria-pressed')).toBe('true')
    expect(wrapper.get('[data-test="locale-es"]').attributes('aria-pressed')).toBe('false')

    // Подпись — язык на самом себе: её ищет тот, кто текущего языка не знает.
    expect(wrapper.get('[data-test="locale-es"]').attributes('title')).toBe('español')
  })

  it('marks the language of a regional locale instead of adding a button for it', async () => {
    const { wrapper } = await mountPlayground('ru-RU')

    expect(wrapper.text()).toContain('Добро пожаловать, Senior Developer!')
    expect(wrapper.findAll('[data-test^="locale-"]').map(button => button.text())).toEqual(['EN', 'RU', 'ES'])
    expect(wrapper.get('[data-test="locale-ru"]').attributes('aria-pressed')).toBe('true')
  })

  it('loads lazy and nested blocks', async () => {
    const { wrapper } = await mountPlayground()

    // The auth block loads lazily, so it is not present until requested.
    expect(wrapper.text()).not.toContain('Auth Block')

    await wrapper.get('[data-test="load-auth"]').trigger('click')
    await settleUi(5)

    expect(wrapper.text()).toContain('Auth Block')
    expect(wrapper.text()).toContain('Lazy loaded')

    await wrapper.get('[data-test="load-articles"]').trigger('click')
    await settleUi()
    await wrapper.get('[data-test="load-terms"]').trigger('click')
    await settleUi()

    expect(wrapper.text()).toContain('Articles')
    expect(wrapper.text()).toContain('Terms')
  })

  it('marks an own-loader block under its own name and a parentless one under the parent', async () => {
    const { wrapper } = await mountPlayground()

    await wrapper.get('[data-test="load-articles"]').trigger('click')
    await settleUi()
    await wrapper.get('[data-test="load-terms"]').trigger('click')
    await settleUi()

    // Ровно та асимметрия, о которой пишет подпись секции: запрошен
    // `page.terms`, а помеченным оказывается `page`.
    expect(wrapper.get('[data-test="loaded-page-blocks"]').text()).toBe('page, page.articles')
  })

  // Блок, загруженный мимо `useI18nScope`, никто не регистрирует — и смена
  // языка его не догружает: на экране остаётся запасной язык или сырой ключ.
  it.each([
    ['en', 'es', ['Articles', 'All terms here.', 'Ship translations', 'Loaded via addLoaders()'], ['Artículos', 'Todos los términos', 'Entrega las traducciones', '¡Cargado con addLoaders()']],
    ['es', 'ru', ['Artículos', 'Todos los términos', 'Entrega las traducciones', '¡Cargado con addLoaders()'], ['Статьи', 'Все условия здесь.', 'Грузи переводы лениво', 'Загружено через addLoaders()']],
  ])('blocks loaded by a button follow the language: %s → %s', async (from, to, before, after) => {
    const { wrapper } = await mountPlayground(from)

    for (const button of ['load-articles', 'load-terms', 'load-lab', 'add-announce', 'inject-runtime', 'memory-register', 'memory-load']) {
      await wrapper.get(`[data-test="${button}"]`).trigger('click')
      await settleUi()
    }
    before.forEach(text => expect(wrapper.text()).toContain(text))
    await wrapper.get('[data-test="memory-unload"]').trigger('click')

    await wrapper.get(`[data-test="locale-${to}"]`).trigger('click')
    await settleUi()

    after.forEach(text => expect(wrapper.text()).toContain(text))
    expect(wrapper.get('[data-test="loaded-page-blocks"]').text()).toBe('page, page.articles')
    expect(wrapper.findAll('p').map(p => p.text())).not.toContain('runtime.hello')
    // `metrics` зарегистрирован, поэтому переход его догрузил — статус об этом знает.
    expect(wrapper.find('[data-test="memory-preview"]').exists()).toBe(true)
  })

  it('shows the package version instead of a hand-written one', async () => {
    const { wrapper } = await mountPlayground()

    expect(wrapper.get('[data-test="package-version"]').text()).toBe(`v${__FINT_I18N_VERSION__}`)
  })

  it('retries a failing loader and reports one final error when attempts run out', async () => {
    const { wrapper } = await mountPlayground()

    // Паузы между попытками настоящие (200 мс, 400 мс) — без подменённых
    // таймеров тест ждал бы их реальным временем.
    vi.useFakeTimers()

    try {
      await wrapper.get('[data-test="retry-recovers"]').trigger('click')
      await vi.advanceTimersByTimeAsync(1000)
      await settleUi()

      // Два отказа и успех: повтор виден по числу попыток, а не по тексту.
      expect(wrapper.get('[data-test="retry-log"]').findAll('li')).toHaveLength(3)
      expect(wrapper.find('[data-test="retry-result"]').exists()).toBe(true)

      await wrapper.get('[data-test="retry-exhausts"]').trigger('click')
      await vi.advanceTimersByTimeAsync(1000)
      await settleUi()

      expect(wrapper.get('[data-test="retry-log"]').findAll('li')).toHaveLength(3)
      expect(wrapper.find('[data-test="retry-failed"]').exists()).toBe(true)
    }
    finally {
      vi.useRealTimers()
    }
  })
})