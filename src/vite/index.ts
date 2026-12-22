import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import type { IncomingHttpHeaders } from 'node:http'
import { dirname, join, resolve, sep } from 'node:path'
import type { Plugin } from 'vite'
import { dictionaryChain } from './locale-chain'

const ENDPOINT = '/__fint-i18n/messages'
const SAFE_SEGMENT = /^(?!__proto__$)[\w-]+$/

export interface FintI18nDevtoolsOptions {
  /**
   * Каталог локалей — тот же, что понимает `fint-i18n-check-messages`:
   * `<локаль>/<блок>.json` (вложенные папки дают точки в имени блока) либо
   * плоский `<локаль>.json`.
   *
   * Относительный путь считается от `root` проекта, а если там такого каталога
   * нет — от рабочего.
   */
  locales: string
}

export interface MessagePatch {
  [locale: string]: Record<string, unknown>
}

/**
 * Куда лечь ключу и что от его пути останется внутри файла. В имя файла идут
 * только безопасные сегменты: путь пришёл по сети.
 */
export function resolveTarget(localeDir: string, path: string[]): { file: string, rest: string[] } {
  const unsafe = path.findIndex(segment => !SAFE_SEGMENT.test(segment))

  for (let i = Math.min(path.length - 1, unsafe < 0 ? path.length : unsafe); i >= 1; i--) {
    const candidate = `${join(localeDir, ...path.slice(0, i))}.json`
    if (existsSync(candidate)) return { file: candidate, rest: path.slice(i) }
  }

  // Ничего похожего нет — заводим файл по первому сегменту: `common.hello`
  // ложится в `common.json`, как и во всех словарях витрины.
  return { file: `${join(localeDir, path[0])}.json`, rest: path.slice(1) }
}

/** Плоское дерево ключей: `{ a: { b: 'x' } }` → `[['a','b'], 'x']`. */
export function flatten(tree: Record<string, unknown>, prefix: string[] = []): [string[], unknown][] {
  const out: [string[], unknown][] = []

  for (const key in tree) {
    const value = tree[key]
    const path = [...prefix, key]

    if (value && typeof value === 'object' && !Array.isArray(value)) out.push(...flatten(value as Record<string, unknown>, path))
    else out.push([path, value])
  }

  return out
}

const isObject = (value: unknown): boolean => !!value && typeof value === 'object'

// Повторяет `isPluralForms` ядра: слой dev-сервера рантайм не импортирует.
const PLURAL_KEY = /^(?:zero|one|two|few|many|other|=-?\d+(?:\.\d+)?)$/
const isPluralForms = (node: Record<string, unknown>): boolean =>
  Object.keys(node).length > 0 && Object.entries(node).every(([key, value]) => PLURAL_KEY.test(key) && typeof value === 'string')

/**
 * Кладёт значение по пути. Возвращает `false`, если перезапись не разрешена, а
 * место занято: заготовка из промахов не должна затирать перевод — ни сам ключ,
 * ни строку, стоящую на пути к нему. Набор плюральных форм — тоже перевод: с
 * посторонним ключом внутри он перестал бы им быть.
 */
export function setDeep(target: Record<string, any>, path: string[], value: unknown, overwrite: boolean): boolean {
  const breaksForms = (node: Record<string, any>, key: string) =>
    !overwrite && !PLURAL_KEY.test(key) && isPluralForms(node)

  let node = target

  for (const segment of path.slice(0, -1)) {
    if (breaksForms(node, segment)) return false

    const taken = Object.hasOwn(node, segment)
    if (!taken || !isObject(node[segment])) {
      if (taken && !overwrite) return false
      node[segment] = {}
    }
    node = node[segment]
  }

  const leaf = path[path.length - 1]
  if (breaksForms(node, leaf) || (!overwrite && Object.hasOwn(node, leaf))) return false

  node[leaf] = value
  return true
}

/**
 * Пришёл ли запрос с чужого сайта. `Sec-Fetch-Site` странице не подделать, но на
 * адреса вроде `http://192.168.0.5` браузер его не шлёт — там судим по `Origin`.
 * Порт не сверяется: бэкенд рядом с Vite — обычная схема. Нет ни того, ни
 * другого — это не браузер, и подставить его чужая страница не может.
 */
function isForeign(headers: IncomingHttpHeaders): boolean {
  const site = headers['sec-fetch-site']
  if (site) return site === 'cross-site'
  if (!headers.origin) return false

  try {
    return new URL(headers.origin).hostname !== new URL(`http://${headers.host}`).hostname
  }
  catch {
    return true
  }
}

function readDictionary(file: string): { content: Record<string, unknown>, indent: string } {
  if (!existsSync(file)) return { content: {}, indent: '  ' }

  const source = readFileSync(file, 'utf8')

  try {
    return { content: JSON.parse(source), indent: /\n([ \t]+)\S/.exec(source)?.[1] ?? '  ' }
  }
  catch {
    throw new Error(`[fint-i18n] cannot parse ${file}`)
  }
}

/**
 * Словари, из которых приехали сообщения локали, от ближнего к дальнему. `ru-RU`
 * без своих файлов обслуживает `ru`, и заводить ей файл с одним ключом нельзя:
 * после перезапуска он заслонил бы собой весь блок.
 */
function findDictionaries(root: string, locale: string): { path: string, flat: boolean }[] {
  const found = dictionaryChain(locale).flatMap((tag) => {
    const dir = join(root, tag)
    // Плоская раскладка (`ru.json`) и каталог (`ru/*.json`) — обе законны.
    if (existsSync(dir)) return [{ path: dir, flat: false }]
    return existsSync(`${dir}.json`) ? [{ path: `${dir}.json`, flat: true }] : []
  })

  return found.length > 0 ? found : [{ path: join(root, locale), flat: false }]
}

/**
 * Записывает патч в словари. Возвращает пути изменённых файлов. Сначала патч
 * целиком проверяется: отказ на одном из ключей не должен оставить на диске
 * половину.
 *
 * Экспортируется отдельно от плагина, потому что вся содержательная часть —
 * здесь, и проверять её сподручнее без поднятого сервера.
 */
export function writePatch(localesRoot: string, patch: MessagePatch, overwrite: boolean): string[] {
  const root = resolve(localesRoot)
  const files = new Map<string, [path: string[], value: unknown][]>()

  for (const locale in patch) {
    if (!SAFE_SEGMENT.test(locale)) throw new Error(`[fint-i18n] unsafe locale name: ${locale}`)

    const dictionaries = findDictionaries(root, locale)

    for (const [path, value] of flatten(patch[locale])) {
      // У региона могут быть свои только некоторые блоки: ищем файл по цепочке.
      const { path: dictionary, flat }
        = dictionaries.find(({ path: at, flat }) => flat || existsSync(resolveTarget(at, path).file)) ?? dictionaries[0]
      const nameless = !flat && !SAFE_SEGMENT.test(path[0])
      // В каталожной раскладке файл — это блок. Ключу без блока и ключу, чей блок
      // не годится в имя файла, места там нет, и заготовку из-за них не бросают.
      // Точку внутри сегмента панель прислать не может: по точкам она и режет.
      if (!flat && (path.length === 1 || (nameless && !overwrite && !path[0].includes('.')))) continue

      if (nameless || path.includes('__proto__')) {
        throw new Error(`[fint-i18n] unsafe key path: ${path.join('.')}`)
      }

      const { file, rest } = flat ? { file: dictionary, rest: path } : resolveTarget(dictionary, path)

      if (!resolve(file).startsWith(root + sep)) {
        throw new Error(`[fint-i18n] refusing to write outside ${root}`)
      }

      if (!files.has(file)) {
        readDictionary(file)
        files.set(file, [])
      }
      files.get(file)!.push([rest, value])
    }
  }

  // Словарь читается ещё раз прямо перед записью: на диске без учёта регистра
  // блоки `Common` и `common` — один файл, и второй затёр бы первый.
  return [...files].filter(([file, entries]) => {
    const { content, indent } = readDictionary(file)
    const changed = entries.filter(([path, value]) => setDeep(content, path, value, overwrite)).length > 0
    if (!changed) return false

    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, `${JSON.stringify(content, null, indent)}\n`)
    return true
  }).map(([file]) => file)
}

/**
 * Плагин dev-сервера: принимает от панели devtools ключи и дописывает их в
 * словари на диске. Замыкает цикл «промах виден → ключ заведён», который иначе
 * заканчивается выгрузкой JSON и копированием руками.
 *
 * `apply: 'serve'` не декоративен: эндпоинт пишет файлы, и в прод-сборке его не
 * должно существовать ни в каком виде.
 */
export function fintI18nDevtools(options: FintI18nDevtoolsOptions): Plugin {
  let root = resolve(options.locales)
  /** Что плагин записал сам: путь в нотации Vite → содержимое. */
  const own = new Map<string, string>()

  return {
    name: 'fint-i18n-devtools',
    apply: 'serve',

    configResolved(config) {
      const fromProject = resolve(config.root, options.locales)
      if (existsSync(fromProject) || !existsSync(root)) root = fromProject
    },

    // Правка из панели уже применена в памяти страницы. Перезагрузка по ней
    // сбросила бы и саму панель, и состояние приложения.
    async handleHotUpdate({ file, read }) {
      if (!own.has(file)) return undefined
      if (own.get(file) === await read()) return []

      own.delete(file)
      return undefined
    },

    configureServer(server) {
      server.middlewares.use(ENDPOINT, (req, res) => {
        res.setHeader('content-type', 'application/json')
        const refuse = (status: number, error: string) => {
          res.statusCode = status
          res.end(JSON.stringify({ ok: false, error }))
        }

        if (req.method === 'GET') {
          res.end(JSON.stringify({ ok: true, locales: root }))
          return
        }

        if (req.method !== 'POST') return refuse(405, 'only GET and POST are supported')

        // Чужая страница может послать POST на localhost, но только «простым»
        // запросом: с JSON браузер сначала спросит разрешения. Получить его она
        // может при `server.cors: true`, поэтому проверяется и сам источник.
        if (isForeign(req.headers)) return refuse(403, 'a request from another site is refused')
        if (!req.headers['content-type']?.startsWith('application/json')) return refuse(415, 'application/json is expected')

        let body = ''
        // Без этого многобайтный символ на стыке двух чанков превращается в мусор.
        req.setEncoding('utf8')
        req.on('data', (chunk) => { body += chunk })
        req.on('end', () => {
          try {
            const { patch, overwrite } = JSON.parse(body || '{}')
            const written = writePatch(root, patch ?? {}, overwrite === true)
            for (const file of written) own.set(file.split(sep).join('/'), readFileSync(file, 'utf8'))

            res.end(JSON.stringify({ ok: true, written }))
          }
          catch (error) {
            refuse(400, error instanceof Error ? error.message : String(error))
          }
        })
      })
    },
  }
}

export { ENDPOINT as FINT_I18N_DEVTOOLS_ENDPOINT }
