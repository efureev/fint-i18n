import { describe, expect, it } from 'vitest'
import { createFintI18n } from '../instance'
import type { LocaleLoaderCollection, MessageSchema } from '../types'

/**
 * Случайные последовательности монтирований, уходов, ручных загрузок, смен
 * локали, отказов сети и `addLoaders()`. Перебор сочетаний вручную здесь не
 * работает: ошибки сидят в порядке событий. Номер сценария — его зерно.
 */
const SCENARIOS = 400
const STEPS = 25

/** Предок приносит ключи и в поддеревья своих вложенных блоков. */
const DICTIONARIES: Record<string, MessageSchema> = {
  'p': { own: 'x', a: { fromP: 'x', x: { fromP: 'x' } }, b: { fromP: 'x' } },
  'p.a': { own: 'x', x: { fromPA: 'x' } },
  'p.a.x': { own: 'x' },
  'p.b': { own: 'x' },
  'q': { own: 'x', a: { fromQ: 'x' } },
  'q.a': { own: 'x' },
  'r.a': { own: 'x' },
  'r.b': { own: 'x' },
}
const NAMES = Object.keys(DICTIONARIES)
const REQUESTS = [...NAMES, 'p.c', 'q.z', 'p.*', 'p.**', 'r.*']
const LOCALES = ['en', 'ru']

function leaves(tree: MessageSchema, prefix: string): string[] {
  return Object.entries(tree).flatMap(([key, value]) =>
    typeof value === 'object' ? leaves(value, `${prefix}.${key}`) : [`${prefix}.${key}`])
}

function createRandom(seed: number) {
  let state = seed
  const next = () => (state = (state * 1664525 + 1013904223) >>> 0) / 2 ** 32

  return { chance: (p: number) => next() < p, pick: <T>(items: T[]): T => items[Math.floor(next() * items.length)] }
}

async function settle() {
  for (let i = 0; i < 12; i++) await new Promise(resolve => setTimeout(resolve))
}

/** Возвращает нарушенные инварианты — пустой список, если всё в порядке. */
async function play(seed: number, manual: boolean): Promise<string[]> {
  const { chance, pick } = createRandom(seed)
  const registered = new Map(LOCALES.map(locale => [locale, new Set<string>()]))
  let offline = false

  const loadersFor = (names: string[], locale: string): LocaleLoaderCollection => {
    names.forEach(name => registered.get(locale)!.add(name))

    return {
      [locale]: Object.fromEntries(names.map(name => [name, async () => {
        if (chance(0.5)) await new Promise(resolve => setTimeout(resolve))
        if (offline && chance(0.3)) throw new Error('offline')

        return DICTIONARIES[name]
      }])),
    }
  }

  const i18n = createFintI18n({
    locale: 'en',
    fallbackLocale: 'ru',
    preloadFallback: chance(0.5),
    unloadUnusedBlocks: true,
    loaders: LOCALES.map(locale => loadersFor(NAMES.filter(() => chance(0.5)), locale)),
  })
  i18n.hooks.on('onError', () => {})
  i18n.hooks.on('onWarning', () => {})

  const load = (block: string, locale?: string) => void i18n.loadBlock(block, locale).catch(() => {})
  const mounted: string[][] = []
  const mount = () => {
    const blocks = chance(0.5) ? [pick(REQUESTS)] : [pick(REQUESTS), pick(REQUESTS)]
    mounted.push(blocks)
    blocks.forEach((block) => { i18n.registerUsage(block); load(block) })
  }
  const unmount = () => {
    const blocks = pick(mounted)
    if (!blocks) return
    mounted.splice(mounted.indexOf(blocks), 1)
    blocks.forEach(i18n.unregisterUsage)
  }
  const extend = () => {
    const locale = pick(LOCALES)
    const missing = NAMES.filter(name => !registered.get(locale)!.has(name))
    if (missing.length > 0) i18n.addLoaders(loadersFor([pick(missing)], locale))
  }

  const actions = [mount, mount, mount, unmount, unmount, unmount, extend, () => void i18n.setLocale(pick(LOCALES))]
  if (manual) actions.push(() => load(pick(REQUESTS), pick(LOCALES)), () => { offline = !offline })

  for (let step = 0; step < STEPS; step++) {
    pick(actions)()
    if (chance(0.5)) await Promise.resolve()
    if (chance(0.2)) await settle()
  }

  offline = false
  await settle()
  await i18n.loadUsedBlocks(i18n.locale.value)

  const locale = i18n.locale.value
  const broken = mounted.flat().filter(block => !block.includes('*')).flatMap((block) => {
    let served = block
    while (served && !registered.get(locale)!.has(served)) served = served.slice(0, Math.max(0, served.lastIndexOf('.')))

    return served ? leaves(DICTIONARIES[served], served).filter(key => !i18n.te(key, locale)) : []
  })

  while (mounted.length > 0) unmount()
  await settle()
  // Загруженное вручную держать никто не запрещал, поэтому утечку ищем без него.
  const leaked = manual ? [] : Object.values(i18n.getLoadedBlocks()).flat()

  return [...broken.map(key => `сырой ключ ${key}`), ...leaked.map(block => `остался ${block}`)]
}

describe('жизненный цикл блоков в случайном порядке событий', () => {
  it.each([
    ['после ухода всех компонентов память пуста, у живых переводы на месте', false],
    ['ручные загрузки и отказы сети не оставляют живым сырых ключей', true],
  ])('%s', async (_, manual) => {
    const seeds = Array.from({ length: SCENARIOS }, (_, index) => index + 1)
    const results = await Promise.all(seeds.map(async seed => ({ seed, problems: await play(seed, manual) })))

    expect(results.filter(result => result.problems.length > 0)).toEqual([])
  })
})
