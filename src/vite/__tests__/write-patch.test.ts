import { createServer, request, type RequestListener } from 'node:http'
import type { AddressInfo } from 'node:net'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { DEV_SERVER_ENDPOINT } from '../../devtools/dev-server'
import { FINT_I18N_DEVTOOLS_ENDPOINT, fintI18nDevtools, flatten, resolveTarget, setDeep, writePatch } from '../index'

function fixture(files: Record<string, unknown>) {
  const root = mkdtempSync(join(tmpdir(), 'fint-vite-'))

  for (const [path, content] of Object.entries(files)) {
    const full = join(root, path)
    mkdirSync(join(full, '..'), { recursive: true })
    writeFileSync(full, `${JSON.stringify(content, null, 2)}\n`)
  }

  return root
}

const read = (root: string, path: string) => JSON.parse(readFileSync(join(root, path), 'utf8'))

describe('эндпоинт', () => {
  // Строка продублирована по разные стороны слоя: браузер и node. Разъедутся —
  // панель будет молча писать в никуда.
  it('совпадает у плагина и у клиента', () => {
    expect(FINT_I18N_DEVTOOLS_ENDPOINT).toBe(DEV_SERVER_ENDPOINT)
  })
})

describe('flatten / setDeep / resolveTarget', () => {
  it('разворачивает дерево в пути', () => {
    expect(flatten({ a: { b: 'x', c: { d: 'y' } } })).toEqual([[['a', 'b'], 'x'], [['a', 'c', 'd'], 'y']])
  })

  it('не затирает существующее значение без разрешения', () => {
    const target = { a: { b: 'old' } }

    expect(setDeep(target, ['a', 'b'], 'new', false)).toBe(false)
    expect(target.a.b).toBe('old')

    expect(setDeep(target, ['a', 'b'], 'new', true)).toBe(true)
    expect(target.a.b).toBe('new')
  })

  it('находит самый глубокий существующий файл блока', () => {
    const root = fixture({ 'en/widgets/alpha.json': { title: 'A' }, 'en/common.json': { hello: 'H' } })

    expect(resolveTarget(join(root, 'en'), ['widgets', 'alpha', 'title']))
      .toEqual({ file: join(root, 'en/widgets/alpha.json'), rest: ['title'] })
    expect(resolveTarget(join(root, 'en'), ['common', 'hello']))
      .toEqual({ file: join(root, 'en/common.json'), rest: ['hello'] })
  })

  it('для незнакомого блока заводит файл по первому сегменту', () => {
    const root = fixture({ 'en/common.json': {} })

    expect(resolveTarget(join(root, 'en'), ['auth', 'login']))
      .toEqual({ file: join(root, 'en/auth.json'), rest: ['login'] })
  })
})

describe('writePatch', () => {
  it('дописывает ключи в каталожную раскладку, не трогая соседей', () => {
    const root = fixture({ 'en/common.json': { hello: 'Hello' }, 'ru/common.json': { hello: 'Привет' } })

    const written = writePatch(root, { ru: { common: { bye: '' } } }, false)

    expect(written).toEqual([join(root, 'ru/common.json')])
    expect(read(root, 'ru/common.json')).toEqual({ hello: 'Привет', bye: '' })
    expect(read(root, 'en/common.json')).toEqual({ hello: 'Hello' })
  })

  it('уважает вложенные файлы блоков', () => {
    const root = fixture({ 'en/widgets/alpha.json': { title: 'A' } })

    writePatch(root, { en: { widgets: { alpha: { lead: 'L' } } } }, false)

    expect(read(root, 'en/widgets/alpha.json')).toEqual({ title: 'A', lead: 'L' })
  })

  it('понимает плоскую раскладку', () => {
    const root = fixture({ 'en.json': { common: { hello: 'Hello' } } })

    writePatch(root, { en: { common: { bye: '' } } }, false)

    expect(read(root, 'en.json')).toEqual({ common: { hello: 'Hello', bye: '' } })
  })

  it('без overwrite существующий перевод остаётся', () => {
    const root = fixture({ 'ru/common.json': { hello: 'Привет' } })

    expect(writePatch(root, { ru: { common: { hello: '' } } }, false)).toEqual([])
    expect(read(root, 'ru/common.json')).toEqual({ hello: 'Привет' })

    writePatch(root, { ru: { common: { hello: 'Здравствуйте' } } }, true)
    expect(read(root, 'ru/common.json')).toEqual({ hello: 'Здравствуйте' })
  })

  it('создаёт файл нового блока', () => {
    const root = fixture({ 'en/common.json': {} })

    writePatch(root, { en: { auth: { login: '' } } }, false)

    expect(read(root, 'en/auth.json')).toEqual({ login: '' })
  })

  it('отказывается писать за пределы каталога локалей', () => {
    const root = fixture({ 'en/common.json': {} })

    // Путь приходит по сети, поэтому проверяется каждый сегмент.
    expect(() => writePatch(root, { '../evil': { a: 'x' } }, false)).toThrow('unsafe locale')
    expect(() => writePatch(root, { en: { '../../etc': { passwd: 'x' } } }, false)).toThrow('unsafe key path')
  })

  it('не принимает __proto__ сегментом пути', () => {
    const root = fixture({ 'en/common.json': {} })
    const hostile = JSON.parse('{"common":{"__proto__":{"polluted":"yes"}}}')

    expect(() => writePatch(root, { en: hostile }, true)).toThrow('unsafe key path')
    expect(({} as Record<string, unknown>).polluted).toBeUndefined()
  })

  it('без overwrite не затирает строку, стоящую на пути к ключу', () => {
    const root = fixture({ 'en/common.json': { hello: 'Hi' } })
    const patch = { en: { common: { hello: { sub: '' } } } }

    expect(writePatch(root, patch, false)).toEqual([])
    expect(read(root, 'en/common.json')).toEqual({ hello: 'Hi' })

    writePatch(root, patch, true)
    expect(read(root, 'en/common.json')).toEqual({ hello: { sub: '' } })
  })

  it('без overwrite не превращает набор плюральных форм в раздел', () => {
    const files = { one: '{n} file', other: '{n} files' }
    const root = fixture({ 'en/common.json': { files } })

    expect(writePatch(root, { en: { common: { files: { title: '' } } } }, false)).toEqual([])
    expect(read(root, 'en/common.json')).toEqual({ files })
  })

  it('в том числе набор, которым является весь блок', () => {
    const files = { one: '{n} file', other: '{n} files' }
    const root = fixture({ 'en/files.json': files })

    expect(writePatch(root, { en: { files: { title: '' } } }, false)).toEqual([])
    expect(read(root, 'en/files.json')).toEqual(files)
  })

  it('а недостающую форму в набор дописывает', () => {
    const root = fixture({ 'ru/common.json': { files: { other: '{n} файла' } } })

    writePatch(root, { ru: { common: { files: { few: '{n} файла' } } } }, false)

    expect(read(root, 'ru/common.json')).toEqual({ files: { other: '{n} файла', few: '{n} файла' } })
  })

  it('ключ без блока в каталожной раскладке класть некуда', () => {
    const root = fixture({ 'en/common.json': {} })

    expect(writePatch(root, { en: { hello: '' } }, false)).toEqual([])
    expect(existsSync(join(root, 'en/hello.json'))).toBe(false)
  })

  it('заводит ключ, чьё имя совпало с унаследованным', () => {
    const root = fixture({ 'en/common.json': {} })

    writePatch(root, { en: { common: { toString: '' } } }, false)

    expect(Object.keys(read(root, 'en/common.json'))).toEqual(['toString'])
  })

  it('сохраняет форматирование словарей: два пробела и перевод строки', () => {
    const root = fixture({ 'en/common.json': { hello: 'Hello' } })

    writePatch(root, { en: { common: { bye: 'Bye' } } }, false)

    expect(readFileSync(join(root, 'en/common.json'), 'utf8'))
      .toBe('{\n  "hello": "Hello",\n  "bye": "Bye"\n}\n')
  })
})

describe('плагин', () => {
  it('живёт только на dev-сервере', () => {
    const plugin = fintI18nDevtools({ locales: 'anywhere' })

    expect(plugin.name).toBe('fint-i18n-devtools')
    // Эндпоинт пишет файлы — в прод-сборке его быть не должно ни в каком виде.
    expect(plugin.apply).toBe('serve')
  })
})

/** Ручка эндпоинта, снятая с плагина: настоящего dev-сервера здесь нет. */
function handler(root: string) {
  const plugin = fintI18nDevtools({ locales: root })
  const captured: ((req: FakeRequest, res: FakeResponse) => void)[] = []
  const server = { middlewares: { use: (_: string, fn: (req: FakeRequest, res: FakeResponse) => void) => { captured.push(fn) } } }

  ;(plugin.configureServer as (s: unknown) => void)(server)
  const [handle] = captured
  if (!handle) throw new Error('плагин не повесил обработчик')

  return handle
}

interface FakeRequest {
  method: string
  headers: Record<string, string>
  setEncoding: (encoding: string) => void
  on: (event: string, fn: (chunk?: string) => void) => void
}

interface FakeResponse {
  statusCode: number
  setHeader: (name: string, value: string) => void
  end: (body?: string) => void
}

function call(root: string, method: string, body?: string) {
  const listeners: Record<string, ((chunk?: string) => void)[]> = {}
  const res = { statusCode: 200, headers: {} as Record<string, string>, body: '' }
  const response: FakeResponse = {
    get statusCode() { return res.statusCode },
    set statusCode(value: number) { res.statusCode = value },
    setHeader: (name, value) => { res.headers[name] = value },
    end: (payload) => { res.body = payload ?? '' },
  }

  handler(root)({
    method,
    headers: { 'content-type': 'application/json' },
    setEncoding: () => {},
    on: (event, fn) => { (listeners[event] ??= []).push(fn) },
  }, response)

  if (body !== undefined) {
    listeners.data?.forEach(fn => fn(body))
    listeners.end?.forEach(fn => fn())
  }

  return { ...res, json: () => JSON.parse(res.body) }
}

describe('эндпоинт плагина', () => {
  it('на GET отвечает каталогом локалей', () => {
    const root = fixture({ 'en/common.json': { hello: 'Hello' } })
    const res = call(root, 'GET')

    expect(res.headers['content-type']).toBe('application/json')
    expect(res.json()).toEqual({ ok: true, locales: root })
  })

  it('прочие методы отклоняет', () => {
    expect(call(fixture({}), 'DELETE').statusCode).toBe(405)
  })

  it('на POST пишет патч и называет тронутые файлы', () => {
    const root = fixture({ 'en/common.json': { hello: 'Hello' } })
    const res = call(root, 'POST', JSON.stringify({ patch: { en: { common: { bye: 'Bye' } } } }))

    expect(res.json().ok).toBe(true)
    expect(res.json().written).toEqual([join(root, 'en/common.json')])
    expect(read(root, 'en/common.json')).toEqual({ hello: 'Hello', bye: 'Bye' })
  })

  it('пустое тело — не ошибка, просто писать нечего', () => {
    expect(call(fixture({}), 'POST', '').json()).toEqual({ ok: true, written: [] })
  })

  it('на битом теле отвечает 400 и текстом ошибки, а не падает', () => {
    const res = call(fixture({}), 'POST', '{ это не json')

    expect(res.statusCode).toBe(400)
    expect(res.json().ok).toBe(false)
    expect(res.json().error).toBeTypeOf('string')
  })

  it('путь с выходом вверх отклоняется, и отказ доезжает до клиента', () => {
    const root = fixture({})
    const res = call(root, 'POST', JSON.stringify({ patch: { en: { '../../escape': { key: 'x' } } } }))

    expect(res.statusCode).toBe(400)
    expect(res.json().error).toContain('unsafe key path')
  })

  it('нечитаемый словарь называется по имени', () => {
    const root = fixture({})
    mkdirSync(join(root, 'en'), { recursive: true })
    writeFileSync(join(root, 'en/common.json'), '{ сломано')

    const res = call(root, 'POST', JSON.stringify({ patch: { en: { common: { key: 'x' } } } }))

    expect(res.statusCode).toBe(400)
    expect(res.json().error).toContain('cannot parse')
  })
})

/** Настоящий HTTP: поддельный запрос не воспроизвёл бы ни заголовков, ни разрыва чанков. */
async function post(root: string, contentType: string, chunks: Uint8Array[], headers: Record<string, string> = {}) {
  const server = createServer(handler(root) as unknown as RequestListener)
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))

  try {
    return await new Promise<number | undefined>((resolve, reject) => {
      const req = request({
        port: (server.address() as AddressInfo).port,
        host: '127.0.0.1',
        method: 'POST',
        headers: { 'content-type': contentType, ...headers },
      }, (res) => { res.resume().on('end', () => resolve(res.statusCode)) })
      req.on('error', reject)

      const send = (index: number) => {
        if (index === chunks.length) req.end()
        else req.write(chunks[index], () => setTimeout(send, 20, index + 1))
      }
      send(0)
    })
  }
  finally {
    server.close()
  }
}

describe('эндпоинт по настоящему HTTP', () => {
  const body = new TextEncoder().encode(JSON.stringify({ patch: { en: { common: { bye: 'Пока' } } } }))

  it('собирает символ, разрезанный границей чанка', async () => {
    const root = fixture({ 'en/common.json': {} })
    // Первый байт кириллической буквы — и сразу разрыв.
    const cut = body.findIndex(byte => byte > 127) + 1

    expect(await post(root, 'application/json', [body.slice(0, cut), body.slice(cut)])).toBe(200)
    expect(read(root, 'en/common.json')).toEqual({ bye: 'Пока' })
  })

  it('отклоняет «простой» запрос, который чужая страница шлёт без разрешения', async () => {
    const root = fixture({ 'en/common.json': {} })

    expect(await post(root, 'text/plain', [body])).toBe(415)
    expect(read(root, 'en/common.json')).toEqual({})
  })

  it('отклоняет чужой сайт и тогда, когда CORS dev-сервера открыт всем', async () => {
    const root = fixture({ 'en/common.json': {} })

    expect(await post(root, 'application/json', [body], { 'sec-fetch-site': 'cross-site' })).toBe(403)
    expect(read(root, 'en/common.json')).toEqual({})
    expect(await post(root, 'application/json', [body], { 'sec-fetch-site': 'same-origin' })).toBe(200)
  })

  // На адреса вроде `http://192.168.0.5` браузер `Sec-Fetch-Site` не шлёт.
  it.each([
    ['чужой сайт', 'https://evil.example', 403],
    ['изолированный фрейм', 'null', 403],
    ['та же страница', 'http://127.0.0.1:5173', 200],
    ['бэкенд на другом порту', 'http://127.0.0.1:8000', 200],
  ])('без Sec-Fetch-Site судит по Origin: %s', async (_, origin, status) => {
    const root = fixture({ 'en/common.json': {} })

    expect(await post(root, 'application/json', [body], { origin })).toBe(status)
    expect(read(root, 'en/common.json')).toEqual(status === 200 ? { bye: 'Пока' } : {})
  })
})

describe('writePatch: словари не из латиницы и не с двумя пробелами', () => {
  const raw = (root: string, path: string) => readFileSync(join(root, path), 'utf8')

  it('ключ внутри файла блока может быть любым', () => {
    const root = fixture({ 'en/common.json': { a: 'x' } })

    writePatch(root, { en: { common: { 'not found': 'NF', 'привет': 'П', 'a/b': '..' } } }, true)

    expect(read(root, 'en/common.json')).toEqual({ 'a': 'x', 'not found': 'NF', 'привет': 'П', 'a/b': '..' })
  })

  it('небезопасный сегмент не участвует в поиске файла', () => {
    const root = fixture({ 'en/common.json': {}, 'secret.json': { a: 'x' } })

    writePatch(root, { en: { common: { '../../secret': { a: 'hacked' } } } }, true)

    expect(read(root, 'secret.json')).toEqual({ a: 'x' })
    expect(read(root, 'en/common.json')).toEqual({ '../../secret': { a: 'hacked' } })
  })

  it('промах без блока — `t(\'Save changes\')` — не срывает остальную заготовку', () => {
    const root = fixture({ 'en/common.json': { a: 'x' } })

    writePatch(root, { en: { 'Save changes': '', 'common': { b: '' } } }, false)

    expect(read(root, 'en/common.json')).toEqual({ a: 'x', b: '' })
  })

  it('промах, чей первый сегмент не годится в имя файла, — тоже', () => {
    const root = fixture({ 'en/common.json': { a: 'x' } })

    writePatch(root, { en: { 'Settings page': { title: '' }, 'common': { b: '' } } }, false)

    expect(read(root, 'en/common.json')).toEqual({ a: 'x', b: '' })
  })

  // На диске без учёта регистра (macOS, Windows) это один и тот же файл.
  it('блоки, которые отличаются регистром, не затирают друг друга', () => {
    const root = fixture({ 'en/common.json': { a: 'x' } })

    writePatch(root, { en: { Common: { b: 'y' }, common: { c: 'z' }, New: { d: '1' }, new: { e: '2' } } }, true)

    const everything = Object.assign({}, ...readdirSync(join(root, 'en')).map(file => read(root, `en/${file}`)))
    expect(everything).toEqual({ a: 'x', b: 'y', c: 'z', d: '1', e: '2' })
  })

  it('отказ не оставляет на диске половину патча', () => {
    const root = fixture({ 'en/common.json': { a: 'x' } })

    expect(() => writePatch(root, { en: { 'common': { b: 'y' }, '../x': { c: 'z' } } }, true)).toThrow('unsafe key path')
    expect(read(root, 'en/common.json')).toEqual({ a: 'x' })
  })

  it.each([['табы', '\t'], ['четыре пробела', '    ']])('отступ файла сохраняется — %s', (_, indent) => {
    const root = fixture({})
    mkdirSync(join(root, 'en'))
    writeFileSync(join(root, 'en/common.json'), `{\n${indent}"a": "x"\n}\n`)

    writePatch(root, { en: { common: { b: 'y' } } }, true)

    expect(raw(root, 'en/common.json')).toBe(`{\n${indent}"a": "x",\n${indent}"b": "y"\n}\n`)
  })
})

describe('горячая замена', () => {
  function plugin(root: string) {
    const instance = fintI18nDevtools({ locales: root }) as any
    let handler!: RequestListener
    instance.configureServer({ middlewares: { use: (_path: string, fn: RequestListener) => { handler = fn } } })

    const update = (path: string) => instance.handleHotUpdate({
      file: join(root, path),
      read: async () => readFileSync(join(root, path), 'utf8'),
    })

    return { handler, update }
  }

  async function post(handler: RequestListener, body: unknown) {
    const server = createServer(handler)
    await new Promise<void>(done => server.listen(0, '127.0.0.1', done))
    const { port } = server.address() as AddressInfo

    await fetch(`http://127.0.0.1:${port}/`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }).then(response => response.text())
    server.close()
  }

  it('собственная запись не перезагружает страницу, чужая правка — перезагружает', async () => {
    const root = fixture({ 'en/common.json': { a: 'x' } })
    const { handler, update } = plugin(root)

    expect(await update('en/common.json')).toBeUndefined()

    await post(handler, { patch: { en: { common: { a: 'y' } } }, overwrite: true })
    // Наблюдатель может сообщить об одной записи дважды.
    expect(await update('en/common.json')).toEqual([])
    expect(await update('en/common.json')).toEqual([])

    const own = readFileSync(join(root, 'en/common.json'), 'utf8')
    writeFileSync(join(root, 'en/common.json'), '{ "a": "z" }')
    expect(await update('en/common.json')).toBeUndefined()

    // Возврат к тому, что когда-то записал плагин, — тоже чужая правка.
    writeFileSync(join(root, 'en/common.json'), own)
    expect(await update('en/common.json')).toBeUndefined()
  })
})
