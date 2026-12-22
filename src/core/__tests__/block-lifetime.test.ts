import { describe, expect, it } from 'vitest'
import { createFintI18n } from '../instance'
import { getSSRState, hydrate } from '../ssr'
import type { LocaleLoaderCollection } from '../types'

function create(en: LocaleLoaderCollection[string]) {
  return createFintI18n({ locale: 'en', unloadUnusedBlocks: true, loaders: { en } })
}

async function use(i18n: ReturnType<typeof create>, ...blocks: string[]) {
  for (const block of blocks) {
    i18n.registerUsage(block)
    await i18n.loadBlock(block)
  }
}

describe('unloadUnusedBlocks: блоки одного поддерева', () => {
  it('блок, обслуженный лоадером предка, загружается заново после размонтирования', async () => {
    const i18n = create({ pages: async () => ({ articles: { title: 'A' } }) })

    await use(i18n, 'pages.articles')
    i18n.unregisterUsage('pages.articles')
    expect(i18n.getLoadedBlocks()).toEqual({})

    await use(i18n, 'pages.articles')
    expect(i18n.t('pages.articles.title')).toBe('A')
  })

  it('снятие предка не забирает переводы у используемого потомка', async () => {
    const i18n = create({
      'pages': async () => ({ title: 'P' }),
      'pages.articles': async () => ({ title: 'A' }),
    })

    await use(i18n, 'pages', 'pages.articles')
    i18n.unregisterUsage('pages')

    expect(i18n.t('pages.articles.title')).toBe('A')
  })

  it('снятие потомка не забирает ключи, которые принёс используемый предок', async () => {
    const i18n = create({
      'pages': async () => ({ articles: { heading: 'H' } }),
      'pages.articles': async () => ({ body: 'B' }),
    })

    await use(i18n, 'pages', 'pages.articles')
    i18n.unregisterUsage('pages.articles')

    expect(i18n.t('pages.articles.heading')).toBe('H')
  })

  it('соседи под одним лоадером: блок живёт, пока нужен хотя бы одному', async () => {
    const i18n = create({ pages: async () => ({ a: { t: 'A' }, b: { t: 'B' } }) })

    await use(i18n, 'pages.a', 'pages.b')

    i18n.unregisterUsage('pages.a')
    expect(i18n.t('pages.b.t')).toBe('B')

    i18n.unregisterUsage('pages.b')
    expect(i18n.getLoadedBlocks()).toEqual({})
  })

  it.each([
    ['предок уходит первым', ['pages', 'pages.articles']],
    ['потомок уходит первым', ['pages.articles', 'pages']],
  ])('поддерево освобождается целиком: %s', async (_, order) => {
    const i18n = create({
      'pages': async () => ({ articles: { heading: 'H' } }),
      'pages.articles': async () => ({ body: 'B' }),
    })
    await use(i18n, 'pages', 'pages.articles')

    order.forEach(i18n.unregisterUsage)
    expect(i18n.getLoadedBlocks()).toEqual({})

    await use(i18n, 'pages', 'pages.articles')
    expect(i18n.t('pages.articles.heading')).toBe('H')
  })

  it('паттерн над вложенными блоками снимается целиком', async () => {
    const i18n = create({
      'w.a': async () => ({ b: { x: 'X' } }),
      'w.a.b': async () => ({ t: 'T' }),
    })
    await use(i18n, 'w.**')

    i18n.unregisterUsage('w.**')

    expect(i18n.getLoadedBlocks()).toEqual({})
  })

  it('потомок освобождается, даже если его предок так и не загрузился', async () => {
    const i18n = create({
      'pages': async () => { throw new Error('offline') },
      'pages.articles': async () => ({ body: 'B' }),
    })
    i18n.hooks.on('onError', () => {})
    await use(i18n, 'pages.articles')
    await use(i18n, 'pages').catch(() => {})

    i18n.unregisterUsage('pages.articles')
    expect(i18n.t('pages.articles.body')).toBe('B')

    i18n.unregisterUsage('pages')
    expect(i18n.getLoadedBlocks()).toEqual({})
  })

  it('независимые блоки выгружаются порознь', async () => {
    const i18n = create({ 'w.a': async () => ({ t: 'A' }), 'w.b': async () => ({ t: 'B' }) })

    await use(i18n, 'w.a', 'w.b')
    i18n.unregisterUsage('w.a')

    expect(i18n.getLoadedBlocks()).toEqual({ en: ['w.b'] })
    expect(i18n.te('w.a.t')).toBe(false)
  })
})

describe('unloadUnusedBlocks: блоки, загруженные без компонента', () => {
  const pages = async () => ({ title: 'P', articles: { heading: 'H' } })

  it('уход потомка не забирает предка, загруженного вручную', async () => {
    const i18n = create({ pages })
    await i18n.loadBlock('pages')

    await use(i18n, 'pages.articles')
    i18n.unregisterUsage('pages.articles')

    expect(i18n.t('pages.title')).toBe('P')
    expect(i18n.t('pages.articles.heading')).toBe('H')
  })

  it('и предка, приехавшего с сервера', async () => {
    const server = create({ pages })
    await server.loadBlock('pages')
    const i18n = create({ pages })
    hydrate(i18n, getSSRState(server))

    await use(i18n, 'pages.articles')
    i18n.unregisterUsage('pages.articles')

    expect(i18n.t('pages.title')).toBe('P')
  })

  it('блок, который компонент запросил по имени, уходит вместе с компонентом', async () => {
    const i18n = create({ pages })
    await i18n.loadBlock('pages')

    await use(i18n, 'pages')
    i18n.unregisterUsage('pages')

    expect(i18n.getLoadedBlocks()).toEqual({})
  })

  it('unloadBlock отпускает и загруженный вручную', async () => {
    const i18n = create({ pages })
    await i18n.loadBlock('pages')
    i18n.unloadBlock('pages')

    await use(i18n, 'pages.articles')
    i18n.unregisterUsage('pages.articles')

    expect(i18n.getLoadedBlocks()).toEqual({})
  })
})

describe('unloadUnusedBlocks: неудавшаяся ручная загрузка поддерево не держит', () => {
  it('лоадер упал', async () => {
    const i18n = create({
      'p': async () => { throw new Error('offline') },
      'p.a': async () => ({ t: 'A' }),
    })
    i18n.hooks.on('onError', () => {})
    await i18n.loadBlock('p').catch(() => {})

    await use(i18n, 'p.a')
    i18n.unregisterUsage('p.a')

    expect(i18n.getLoadedBlocks()).toEqual({})
  })

  it('лоадера нет', async () => {
    const i18n = create({ 'w.a': async () => ({ t: 'A' }) })
    i18n.hooks.on('onWarning', () => {})
    await i18n.loadBlock('w')

    await use(i18n, 'w.a')
    i18n.unregisterUsage('w.a')

    expect(i18n.getLoadedBlocks()).toEqual({})
  })
})

describe('unloadUnusedBlocks: unloadBlock одной локали', () => {
  it('не отменяет ручную загрузку, которая ещё идёт в другой', async () => {
    const i18n = createFintI18n({
      locale: 'en',
      unloadUnusedBlocks: true,
      loaders: { en: { a: async () => ({ t: 'A' }) }, ru: { a: async () => ({ t: 'Я' }) } },
    })
    await i18n.loadBlock('a')

    const russian = i18n.loadBlock('a', 'ru')
    i18n.unloadBlock('a', 'en')
    await russian
    await i18n.setLocale('ru')

    expect(i18n.t('a.t')).toBe('Я')
  })

  it('не лишает защиты блок, загруженный вручную в другой', async () => {
    const pages = async () => ({ title: 'P', articles: { heading: 'H' } })
    const i18n = createFintI18n({ locale: 'en', unloadUnusedBlocks: true, loaders: { en: { pages }, ru: { pages } } })
    await i18n.loadBlock('pages', 'en')
    await i18n.loadBlock('pages', 'ru')

    i18n.unloadBlock('pages', 'ru')
    await use(i18n, 'pages.articles')
    i18n.unregisterUsage('pages.articles')

    expect(i18n.t('pages.title')).toBe('P')
  })
})

describe('unloadUnusedBlocks: размонтирование посреди загрузки', () => {
  function pending() {
    let release!: () => void
    const gate = new Promise<void>((resolve) => { release = resolve })
    const i18n = create({ a: async () => { await gate; return { t: 'x' } } })

    return { i18n, release }
  }

  it('блок, которого уже никто не ждёт, в памяти не остаётся', async () => {
    const { i18n, release } = pending()

    i18n.registerUsage('a')
    const load = i18n.loadBlock('a')
    i18n.unregisterUsage('a')
    release()
    await load
    await new Promise(resolve => setTimeout(resolve))

    expect(i18n.getLoadedBlocks()).toEqual({})
  })

  it('чужая зависшая загрузка освобождению не мешает', async () => {
    const { i18n, release } = pending()
    i18n.addLoaders({ en: { hang: () => new Promise(() => {}) } })
    i18n.registerUsage('hang')
    void i18n.loadBlock('hang')

    i18n.registerUsage('a')
    const load = i18n.loadBlock('a')
    i18n.unregisterUsage('a')
    release()
    await load

    expect(i18n.getLoadedBlocks()).toEqual({})
  })

  it('чужая загрузка не забирает блок, загруженный вручную после снятия', async () => {
    const { i18n, release } = pending()
    i18n.addLoaders({ en: { b: async () => ({ t: 'B' }) } })
    await use(i18n, 'b')

    i18n.registerUsage('a')
    const load = i18n.loadBlock('a')
    i18n.unregisterUsage('b')
    await i18n.loadBlock('b')
    release()
    await load
    await new Promise(resolve => setTimeout(resolve))

    expect(i18n.t('b.t')).toBe('B')
  })

  it('и тогда, когда подписчик afterLoadBlock бросил', async () => {
    const { i18n, release } = pending()
    i18n.hooks.on('onError', () => {})
    i18n.hooks.on('afterLoadBlock', () => { throw new Error('subscriber') })

    i18n.registerUsage('a')
    const load = i18n.loadBlock('a').catch(() => {})
    i18n.unregisterUsage('a')
    release()
    await load

    expect(i18n.getLoadedBlocks()).toEqual({})
  })

  it('а запрошенный снова за это время — остаётся', async () => {
    const { i18n, release } = pending()

    i18n.registerUsage('a')
    const load = i18n.loadBlock('a')
    i18n.unregisterUsage('a')
    i18n.registerUsage('a')
    release()
    await load
    await new Promise(resolve => setTimeout(resolve))

    expect(i18n.t('a.t')).toBe('x')
  })
})

describe('unregisterUsage', () => {
  it('снимает ту развёртку паттерна, которая была при регистрации', async () => {
    const i18n = create({ 'w.a': async () => ({ t: 'a' }) })
    await use(i18n, 'w.*')

    i18n.addLoaders({ en: { 'w.b': async () => ({ t: 'b' }) } })
    await use(i18n, 'w.b')
    i18n.unregisterUsage('w.*')

    expect(i18n.t('w.b.t')).toBe('b')
    expect(i18n.te('w.a.t')).toBe(false)
  })

  it('паттерн, который при регистрации ничего не нашёл, ничего и не снимает', async () => {
    const i18n = create({ x: async () => ({ t: 'x' }) })
    i18n.hooks.on('onWarning', () => {})
    i18n.registerUsage('w.*')

    i18n.addLoaders({ en: { 'w.b': async () => ({ t: 'b' }) } })
    await use(i18n, 'w.*')
    i18n.unregisterUsage('w.*')

    expect(i18n.t('w.b.t')).toBe('b')
  })

  it('лишнее снятие не выгружает блок, загруженный вручную', async () => {
    const i18n = create({ a: async () => ({ t: 'x' }) })
    await i18n.loadBlock('a')

    i18n.unregisterUsage('a')

    expect(i18n.t('a.t')).toBe('x')
  })
})

describe('unloadBlock', () => {
  it('снимает отметки вложенных блоков: их сообщения удалены вместе с поддеревом', async () => {
    const i18n = createFintI18n({
      locale: 'en',
      loaders: { en: { 'pages': async () => ({ title: 'P' }), 'pages.articles': async () => ({ title: 'A' }) } },
    })
    await i18n.loadBlock('pages')
    await i18n.loadBlock('pages.articles')

    i18n.unloadBlock('pages')
    expect(i18n.isBlockLoaded('pages.articles')).toBe(false)

    await i18n.loadBlock('pages.articles')
    expect(i18n.t('pages.articles.title')).toBe('A')
  })
})
