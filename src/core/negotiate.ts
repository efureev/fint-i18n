import type { Locale } from './types'

/**
 * Базовый язык тега: `ru-RU` → `ru`. Тег без подтега базового языка не имеет —
 * возвращается `undefined`, иначе `ru` считался бы производным от самого себя.
 *
 * @deprecated Будет убрана в 1.0. Подобрать локаль под тег — `negotiateLocale()`,
 * разобрать сам тег — `new Intl.Locale(tag).language`.
 */
export function baseLanguage(tag: string): string | undefined {
  const dash = tag.indexOf('-')

  return dash > 0 ? tag.slice(0, dash) : undefined
}

/** Тег без последнего подтега: `zh-Hant-TW` → `zh-Hant` → `zh`. */
function parentTag(tag: string): string | undefined {
  const dash = tag.lastIndexOf('-')

  return dash > 0 ? tag.slice(0, dash) : undefined
}

/** Письменность, даже если в теге её нет: `zh-TW` → `Hant`. */
function scriptOf(tag: string): string | undefined {
  try {
    return new Intl.Locale(tag).maximize().script
  }
  catch {
    return undefined
  }
}

/**
 * Теги, словарь которых годится для `tag`, от точного к общему. Подтеги
 * отбрасываются по одному, а перед самим языком идёт он же с письменностью:
 * `zh-TW` → `zh-Hant` → `zh`. Иначе тайваньский читатель получал бы упрощённые
 * иероглифы при наличии традиционных.
 */
export function tagChain(tag: string): string[] {
  const chain: string[] = []
  for (let next: string | undefined = tag; next; next = parentTag(next)) chain.push(next)

  const script = chain.length > 1 && scriptOf(tag)
  if (script) chain.splice(-1, 0, `${chain[chain.length - 1]}-${script}`)

  return chain
}

/**
 * Выбрать локаль из доступных под запрошенные.
 *
 * Порядок запроса важнее точности совпадения: из `['ru-RU', 'en']` при
 * доступных `['en', 'ru']` победит `ru`, а не точное `en`. Каждый запрошенный
 * тег проходит полный каскад — точное совпадение, любой более подробный вариант
 * (`ru` → `ru-RU`), затем то же самое без последнего подтега (`ru-RU` → `ru`) —
 * и только потом наступает очередь следующего. Сначала каскад идёт по локалям той
 * же письменности: `zh-TW` при `zh-Hans` и `zh-Hant` получает вторую.
 *
 * ```ts
 * const locale = negotiateLocale(navigator.languages, i18n.getAvailableLocales(), 'en')
 * ```
 */
export function negotiateLocale(
  requested: readonly Locale[] | Locale | undefined,
  available: readonly Locale[],
  fallback?: Locale,
): Locale | undefined {
  if (!requested || available.length === 0) return fallback

  const tags = typeof requested === 'string' ? [requested] : requested
  if (tags.length === 0) return fallback

  // Теги BCP 47 сравниваются без учёта регистра, но вернуть нужно исходное
  // написание из `available` — оно же ключ словаря.
  const byLower = new Map<string, Locale>()
  for (const locale of available) {
    const lower = locale.toLowerCase()
    if (!byLower.has(lower)) byLower.set(lower, locale)
  }

  const candidates = [...byLower]

  for (const requestedTag of tags) {
    const lower = requestedTag.toLowerCase()
    const script = scriptOf(lower)
    const found = cascade(lower, candidates.filter(([tag]) => scriptOf(tag) === script)) ?? cascade(lower, candidates)
    if (found !== undefined) return found
  }

  return fallback
}

function cascade(requested: string, candidates: [lower: string, locale: Locale][]): Locale | undefined {
  for (let tag: string | undefined = requested; tag; tag = parentTag(tag)) {
    // Второй поиск — обратное направление: запрошен `ru`, а есть только `ru-RU`.
    const found = candidates.find(([lower]) => lower === tag) ?? candidates.find(([lower]) => lower.startsWith(`${tag}-`))
    if (found) return found[1]
  }

  return undefined
}

/**
 * Разобрать заголовок `Accept-Language` в список тегов по убыванию `q`.
 *
 * ```ts
 * parseAcceptLanguage('ru-RU,ru;q=0.9,en;q=0.8') // ['ru-RU', 'ru', 'en']
 * ```
 *
 * Результат предназначен для `negotiateLocale` — это единственный способ
 * выбрать локаль на сервере, где `navigator.languages` нет.
 */
export function parseAcceptLanguage(header: string): Locale[] {
  const parsed: { tag: Locale, q: number }[] = []

  for (const part of header.split(',')) {
    const [rawTag, ...params] = part.split(';')
    const tag = rawTag.trim()

    // `*` — «любая подойдёт»; конкретного тега для сопоставления не даёт.
    if (!tag || tag === '*') continue

    let q = 1
    for (const param of params) {
      const eq = param.indexOf('=')
      if (eq === -1 || param.slice(0, eq).trim() !== 'q') continue

      const value = Number.parseFloat(param.slice(eq + 1))
      if (Number.isFinite(value)) q = value
    }

    // `q=0` — явный отказ от языка, а не низкий приоритет.
    if (q > 0) parsed.push({ tag, q })
  }

  // Сортировка устойчива, поэтому при равном `q` сохраняется порядок заголовка.
  return parsed.sort((a, b) => b.q - a.q).map(entry => entry.tag)
}
