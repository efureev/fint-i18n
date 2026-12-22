import { spawnSync } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import process from 'node:process'
import { describe, expect, it } from 'vitest'

const { bin } = JSON.parse(readFileSync('package.json', 'utf8')) as { bin: Record<string, string> }

function project(files: Record<string, unknown>) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'fint-cli-')))

  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true })
    writeFileSync(join(root, path), typeof content === 'string' ? content : JSON.stringify(content))
  }

  return root
}

function mkdirp(root: string, path: string) {
  mkdirSync(join(root, path), { recursive: true })
  return path
}

/** Запуск ровно так, как его делает `npx`: через симлинк из `node_modules/.bin`. */
function run(name: string, cwd: string, ...args: string[]) {
  const link = join(cwd, 'node_modules/.bin', name)
  mkdirSync(dirname(link), { recursive: true })
  symlinkSync(join(process.cwd(), bin[name]), link)

  const { status, stdout, stderr } = spawnSync(process.execPath, [link, ...args], { cwd, encoding: 'utf8' })

  return { status, stdout, stderr }
}

describe('CLI через симлинк, как его ставит npm', () => {
  it('check-messages находит расхождение и роняет шаг CI', () => {
    const cwd = project({ 'locales/en/common.json': { a: 'x', b: 'y' }, 'locales/ru/common.json': { a: 'x' } })

    const { status, stdout } = run('fint-i18n-check-messages', cwd, 'locales')

    expect(stdout).toContain('common.b — missing in: ru')
    expect(status).toBe(1)
  })

  it('check-messages пропускает согласованные словари', () => {
    const cwd = project({ 'locales/en.json': { a: 'x' }, 'locales/ru.json': { a: 'x' } })

    const { status, stdout } = run('fint-i18n-check-messages', cwd, 'locales')

    expect(stdout).toContain('Dictionaries: en, ru (locales)')
    expect(status).toBe(0)
  })

  it('check-messages складывает блок из файла и одноимённого каталога', () => {
    const cwd = project({
      'locales/en/widgets.json': { title: 'W' },
      'locales/en/widgets/alpha.json': { name: 'A' },
      'locales/ru/widgets.json': { title: 'В' },
    })

    const { status, stdout } = run('fint-i18n-check-messages', cwd, 'locales')

    expect(stdout).toContain('widgets.alpha.name — missing in: ru')
    expect(status).toBe(1)
  })

  it('check-messages не пускает __proto__ из словаря в прототип объектов', () => {
    const files = { one: '{n} file', other: '{n} files' }
    const cwd = project({
      // Слияние двух файлов одного блока: загрязнённый прототип виден тем, что
      // наборы плюральных форм перестают опознаваться.
      'locales/en/widgets/alpha.json': { files },
      'locales/en/widgets.json': '{ "title": "W", "__proto__": { "polluted": "yes" } }',
      'locales/ru/widgets/alpha.json': { files: { one: 'a', few: 'b', many: 'c', other: 'd' } },
      'locales/ru/widgets.json': { title: 'В' },
    })

    const { status, stdout } = run('fint-i18n-check-messages', cwd, 'locales')

    expect(stdout).toContain('every key exists in every locale')
    expect(status).toBe(0)
  })

  it.each([
    ['опечатка', ['--sorce', 'src']],
    ['нет значения', ['--source']],
  ])('check-messages не принимает молча то, чего не понял: %s', (_, args) => {
    const cwd = project({ 'locales/en.json': { a: 'x' }, 'src/a.ts': `t('missing')` })

    const { status, stderr } = run('fint-i18n-check-messages', cwd, 'locales', ...args)

    expect(stderr).toContain(args[0])
    expect(status).toBe(1)
  })

  it('codemod-plurals сохраняет отступ табами', () => {
    const cwd = project({ 'locales/en/common.json': '{\n\t"files": "one:{n} file | other:{n} files"\n}\n' })

    run('fint-i18n-codemod-plurals', cwd, 'locales', '--write')

    expect(readFileSync(join(cwd, 'locales/en/common.json'), 'utf8'))
      .toBe('{\n\t"files": {\n\t\t"one": "{n} file",\n\t\t"other": "{n} files"\n\t}\n}\n')
  })

  it('codemod-plurals переписывает словарь', () => {
    const cwd = project({ 'locales/en/common.json': { files: 'one:{n} file | other:{n} files' } })

    const { status, stdout } = run('fint-i18n-codemod-plurals', cwd, 'locales', '--write')

    expect(stdout).toContain('Converted automatically: 1 (written)')
    expect(status).toBe(0)
    expect(JSON.parse(readFileSync(join(cwd, 'locales/en/common.json'), 'utf8')))
      .toEqual({ files: { one: '{n} file', other: '{n} files' } })
  })
})

describe('CLI: парсер берётся из проекта', () => {
  it('пакет, подключённый ссылкой, видит typescript приложения, а не свой', () => {
    const cwd = project({
      'locales/en/common.json': { a: 'A' },
      'src/main.ts': `t('common.a')`,
      'linked/package.json': { type: 'module' },
    })
    for (const path of Object.values(bin)) copyFileSync(path, join(cwd, 'linked', basename(path)))
    // Приложение и пакет — соседи: подъём из каталога пакета до приложения не доходит.
    const app = join(cwd, 'app')
    mkdirSync(join(app, 'node_modules'), { recursive: true })
    symlinkSync(resolve('node_modules/typescript'), join(app, 'node_modules/typescript'))

    const { stdout, status } = spawnSync(
      process.execPath,
      [join(cwd, 'linked/check-messages.mjs'), '../locales', '--source', '../src'],
      { cwd: app, encoding: 'utf8' },
    )

    expect(stdout).toContain('every key used in code exists in the dictionaries (1 checked)')
    expect(status).toBe(0)
  })
})

describe('CLI: вывод в медленный канал', () => {
  it('не обрывается вместе с процессом', () => {
    const keys = Object.fromEntries(Array.from({ length: 20_000 }, (_, i) => [`key${i}`, 'x']))
    const cwd = project({ 'locales/en/common.json': keys, 'locales/ru/common.json': {} })

    const { stdout } = spawnSync(
      'sh',
      ['-c', '"$0" "$1" locales | (sleep 0.5; cat)', process.execPath, resolve(bin['fint-i18n-check-messages'])],
      { cwd, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 },
    )

    expect(stdout).toContain('common.key19999 — missing in: ru')
    expect(stdout).toContain('No sources given')
  })
})

describe('CLI: ошибка — одна строка, а не стек', () => {
  it.each(Object.keys(bin))('%s: каталога нет', (name) => {
    const { status, stderr } = run(name, project({}), 'nope')

    expect(status).toBe(1)
    expect(stderr).toMatch(/^✗ .*nope/)
    expect(stderr.trim().split('\n')).toHaveLength(1)
  })

  it('check-messages называет словарь, который не разобрался', () => {
    const cwd = project({ 'locales/en/common.json': '{ broken' })

    const { status, stderr } = run('fint-i18n-check-messages', cwd, 'locales')

    expect(status).toBe(1)
    expect(stderr).toMatch(/^✗ .*common\.json/)
    expect(stderr.trim().split('\n')).toHaveLength(1)
  })
})

describe('check-messages: ключи, которые легко прочитать неверно', () => {
  const check = (dictionary: Record<string, unknown>, sources: Record<string, string>, ...args: string[]) => {
    const files = Object.entries(sources).map(([name, code]) => [`src/${name}`, code])
    const cwd = project({ 'locales/en/common.json': dictionary, ...Object.fromEntries(files) })
    symlinkSync(join(process.cwd(), 'node_modules/typescript'), join(cwd, mkdirp(cwd, 'node_modules'), 'typescript'))

    return run('fint-i18n-check-messages', cwd, 'locales', '--source', 'src', ...args)
  }

  it('раздел, который читает tm(), — не пропавший ключ', () => {
    const { status, stdout } = check({ menu: { home: 'Home', about: 'About' } }, { 'a.ts': `tm('common.menu')` }, '--strict')

    expect(stdout).toContain('every key used in code exists')
    expect(status).toBe(0)
  })

  it('раздел, которого в словаре нет, — пропавший', () => {
    const { status, stdout } = check({ a: 'x' }, { 'a.ts': `tm('common.menu')` })

    expect(stdout).toMatch(/missing from the dictionaries \(1\):\n +common\.menu/)
    expect(status).toBe(1)
  })

  it('tm() не прикрывает t() с тем же разделом: он покажет сырой ключ', () => {
    const { status, stdout } = check({ menu: { home: 'Home' } }, { 'a.ts': `tm('common.menu')`, 'b.ts': `t('common.menu')` })

    expect(stdout).toMatch(/missing from the dictionaries \(1\):\n +common\.menu/)
    expect(status).toBe(1)
  })

  it('ключ с точкой в самом словаре назван недостижимым', () => {
    const { status, stdout } = check({ 'a.b': 'x', 'c': 'y' }, { 'a.ts': `t('common.c')` })

    expect(stdout).toMatch(/dot in the name \(1\).*\n +common → "a\.b"/)
    expect(status).toBe(0)
  })
})
describe('CLI: вывод на английском', () => {
  it.each(Object.values(bin))('%s не печатает кириллицу', (path) => {
    const code = readFileSync(path, 'utf8')
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/^\s*\/\/.*$/gm, '')

    expect(code.match(/.*\p{Script=Cyrillic}.*/gu) ?? []).toEqual([])
  })
})
