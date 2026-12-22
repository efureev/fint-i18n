#!/usr/bin/env node
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { basename, extname, join, relative, sep } from 'node:path'
import process from 'node:process'
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'
import { isEntry, pluralCategories, readJson } from './codemod-plural-forms.mjs'

/**
 * Проверка словарей: расхождение локалей, полнота плюральных форм и
 * согласованность с кодом.
 *
 *   node scripts/check-messages.mjs <каталог локалей> [--source <каталог>] [--strict]
 *
 * Каталог локалей устроен как `<локаль>/*.json` либо `<локаль>.json`.
 * `--source` можно указывать несколько раз; без него проверки по коду не идут.
 */

const CATEGORIES = new Set(['zero', 'one', 'two', 'few', 'many', 'other'])
const EXACT_KEY = /^=-?\d+(?:\.\d+)?$/
// Методы, чей первый строковый аргумент является ключом сообщения.
const KEY_METHODS = new Set(['t', 'te', 'tm', '$t'])

/**
 * Форма набора плюральных форм. Дублирует `isPluralForms` из `src/core/plural.ts`
 * намеренно: скрипт публикуется как bin и не может импортировать TypeScript.
 */
function isPluralForms(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false

  let keys = 0
  for (const key in value) {
    if ((!CATEGORIES.has(key) && !EXACT_KEY.test(key)) || typeof value[key] !== 'string') return false
    keys++
  }

  return keys > 0
}

/** Ключи сообщений. Набор форм — один ключ, а не по ключу на форму. */
function collectMessageKeys(tree, prefix = '', into = new Map()) {
  for (const [key, value] of Object.entries(tree)) {
    const path = prefix ? `${prefix}.${key}` : key

    if (value && typeof value === 'object' && !Array.isArray(value) && !isPluralForms(value)) {
      collectMessageKeys(value, path, into)
      continue
    }

    into.set(path, value)
  }

  return into
}

// ---------------------------------------------------------------- словари

const isTree = value => !!value && typeof value === 'object' && !Array.isArray(value)

/** Блок `widgets` может лежать в `widgets.json` и в `widgets/*.json` сразу. */
function mergeTree(target, source) {
  for (const [key, value] of Object.entries(source)) {
    // Словарь приходит извне: по этому ключу слияние ушло бы в `Object.prototype`.
    if (key === '__proto__') continue

    if (isTree(value) && isTree(target[key])) mergeTree(target[key], value)
    else target[key] = value
  }
}

/**
 * Ключи с точкой в имени: `t()` читает точку как вложенность, и `{ "a.b": … }`
 * внутри блока ему недоступен. `prefix` — путь, под которым лежит `tree`; без
 * него это плоский словарь, где на верхнем уровне имена блоков, и точка законна.
 */
function collectDottedKeys(tree, prefix, into) {
  for (const [key, value] of Object.entries(tree)) {
    if (prefix && key.includes('.')) into.add(`${prefix} \u2192 "${key}"`)
    if (isTree(value) && !isPluralForms(value)) collectDottedKeys(value, prefix ? `${prefix}.${key}` : key, into)
  }
}

function readLocales(dir) {
  const locales = new Map()
  const dotted = new Set()

  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry)

    if (statSync(full).isDirectory()) {
      const tree = {}

      for (const file of walk(full)) {
        if (extname(file) !== '.json') continue

        // Имя блока — путь от каталога локали, а не basename: файл
        // `widgets/alpha.json` регистрируется как блок `widgets.alpha`.
        const segments = relative(full, file).replace(/\.json$/, '').split(sep)
        const content = readJson(file)
        if (!isPluralForms(content)) collectDottedKeys(content, segments.join('.'), dotted)
        mergeTree(tree, segments.reduceRight((node, segment) => ({ [segment]: node }), content))
      }

      locales.set(entry, tree)
      continue
    }

    if (extname(entry) === '.json') {
      const content = readJson(full)
      collectDottedKeys(content, '', dotted)
      locales.set(basename(entry, '.json'), content)
    }
  }

  return { locales, dotted: [...dotted].sort() }
}

function* walk(dir) {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry)
    if (statSync(full).isDirectory()) yield * walk(full)
    else yield full
  }
}

// ---------------------------------------------------------------- проверки

export function checkLocaleParity(locales) {
  const byLocale = new Map()
  for (const [locale, tree] of locales) byLocale.set(locale, collectMessageKeys(tree))

  const all = new Set()
  for (const keys of byLocale.values()) for (const key of keys.keys()) all.add(key)

  const problems = []
  for (const key of [...all].sort()) {
    const missing = [...byLocale.keys()].filter(locale => !byLocale.get(locale).has(key))
    if (missing.length > 0 && missing.length < byLocale.size) {
      problems.push({ key, missing })
    }
  }

  return problems
}

export function checkPluralCompleteness(locales) {
  const problems = []

  for (const [locale, tree] of locales) {
    const required = pluralCategories(locale)

    for (const [key, value] of collectMessageKeys(tree)) {
      if (!isPluralForms(value)) continue

      const present = new Set(Object.keys(value).filter(k => CATEGORIES.has(k)))
      const missing = required.filter(category => !present.has(category))

      if (missing.length > 0) problems.push({ locale, key, missing })
    }
  }

  return problems
}

// ---------------------------------------------------------------- код

const SCOPE_FNS = new Set(['useI18nScope', 'useI18nScopeSync'])
const SOURCE_FILES = new Set(['.vue', '.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs'])

/**
 * Парсеры не входят в зависимости пакета: скрипт может запускаться из чужого
 * проекта через `npx`, и тащить туда `typescript` ради проверки словарей
 * неправильно. Он там почти всегда уже есть — а если нет, ошибка должна
 * называть пакет, а не падать стеком модулей.
 *
 * Ищется сначала из проекта, а не рядом со скриптом: пакет, подключённый
 * ссылкой, лежит вне проекта, и подъём от него до парсера не доходит.
 */
async function loadParser(name, purpose) {
  try {
    const module = await import(findInProject(name) ?? name)
    return module.default ?? module
  }
  catch {
    throw new Error(`Parsing ${purpose} files needs the "${name}" package. Install it: npm i -D ${name}`)
  }
}

function findInProject(name) {
  try {
    return pathToFileURL(createRequire(join(process.cwd(), 'index.js')).resolve(name)).href
  }
  catch {
    return undefined
  }
}

/**
 * Ключи из одного файла. Разбор идёт по AST TypeScript, а не регулярками:
 * регулярка не отличит `t('a')` от такой же строки в комментарии.
 *
 * Возвращается три вещи, потому что «ключ использован» бывает трёх видов:
 * прямой вызов, поддерево через `tm()` и вызов относительно блока при
 * `prefix: true`.
 */
async function extractFromScript(code, fileName, acc, parseAs = fileName) {
  const ts = await loadParser('typescript', '.ts/.js')
  // Язык парсер узнаёт по расширению: в `.tsx` и `.js` ждёт JSX, в `.ts` — приведения `<T>value`.
  const source = ts.createSourceFile(parseAs, code, ts.ScriptTarget.Latest, true)

  const literal = node => node && ts.isStringLiteralLike(node) ? node.text : null

  const visit = (node) => {
    if (ts.isCallExpression(node)) {
      const callee = node.expression
      const name = ts.isIdentifier(callee)
        ? callee.text
        : ts.isPropertyAccessExpression(callee)
          ? callee.name.text
          : null

      const [first, second] = node.arguments

      if (name && KEY_METHODS.has(name)) {
        const key = literal(first)

        if (key !== null) {
          // `tm(prefix)` означает, что использовано всё поддерево целиком.
          (name === 'tm' ? acc.subtrees : acc.keys).add(key)
        }
        else if (first) {
          acc.dynamic.push(`${fileName}: ${name}(${first.getText().slice(0, 40)}…)`)
        }
      }

      // `useI18nScope(block, { prefix: true })` делает ключи в этом файле
      // относительными: `t('title')` разрешается как `block.title`.
      if (name && SCOPE_FNS.has(name) && second && ts.isObjectLiteralExpression(second)) {
        const prefixed = second.properties.some(prop =>
          ts.isPropertyAssignment(prop)
          && prop.name.getText() === 'prefix'
          && prop.initializer.kind === ts.SyntaxKind.TrueKeyword)

        if (prefixed) {
          const blocks = literal(first) !== null
            ? [literal(first)]
            : first && ts.isArrayLiteralExpression(first)
              ? first.elements.map(literal).filter(Boolean)
              : []

          for (const block of blocks) acc.prefixes.add(block)
        }
      }
    }

    ts.forEachChild(node, visit)
  }

  visit(source)
}

/**
 * Ключ директивы `v-t` — это само выражение, а не аргумент вызова: `'a.b'` либо
 * `{ path: 'a.b' }`. `null` — ключ собирается на ходу.
 */
async function readDirectiveKey(expression) {
  const ts = await loadParser('typescript', '.ts/.js')
  const [statement] = ts.createSourceFile('v-t.ts', `(${expression})`, ts.ScriptTarget.Latest).statements

  let node = statement?.expression
  while (node && ts.isParenthesizedExpression(node)) node = node.expression
  if (node && ts.isObjectLiteralExpression(node)) {
    node = node.properties.find(prop => ts.isPropertyAssignment(prop) && prop.name.text === 'path')?.initializer
  }

  return node && ts.isStringLiteralLike(node) ? node.text : null
}

async function extractFromVue(code, fileName, acc) {
  const { parse } = await loadParser('@vue/compiler-sfc', '.vue')
  const { descriptor } = parse(code, { filename: fileName })

  for (const block of [descriptor.script, descriptor.scriptSetup]) {
    if (block) await extractFromScript(block.content, fileName, acc, `${fileName}.${block.lang ?? 'js'}`)
  }

  const { template } = descriptor
  if (!template) return

  const foreign = ['src', 'lang'].find(name => template[name] && template[name] !== 'html')
  if (foreign) {
    acc.dynamic.push(`${fileName}: <template ${foreign}="${template[foreign]}"> is not read`)
    return
  }

  // Выражения шаблона — те же вызовы, только строками; прогоняем тем же разбором.
  const expressions = []
  const directives = []
  const collect = (node) => {
    if (node.type === 5 /* INTERPOLATION */ && node.content?.content) {
      expressions.push(node.content.content)
    }

    for (const prop of node.props ?? []) {
      if (prop.type !== 7 /* DIRECTIVE */ || !prop.exp?.content) continue

      // Параметры `v-t` — обычные выражения, и вызовы `t()` в них тоже считаются.
      if (prop.name === 't') directives.push(prop.exp.content.trim())
      expressions.push(prop.exp.content)
    }

    for (const child of node.children ?? []) {
      if (typeof child === 'object') collect(child)
    }
  }
  collect(template.ast)

  for (const directive of directives) {
    const key = await readDirectiveKey(directive)
    if (key !== null) acc.keys.add(key)
    else acc.dynamic.push(`${fileName}: v-t="${directive.slice(0, 40)}…"`)
  }

  for (const expression of expressions) {
    await extractFromScript(`(${expression})`, fileName, acc)
  }
}

export async function extractUsedKeys(dirs) {
  // `used` — для поиска неиспользуемых: сюда попадают все трактовки ключа,
  // потому что лишняя пометка «использован» безопасна.
  // `probes` — для поиска отсутствующих: ключ считается пропавшим, только если
  // в словарях нет **ни одной** его трактовки. Симметричное послабление здесь
  // дало бы ложные тревоги на файлах, где префиксные и абсолютные вызовы
  // соседствуют.
  // `sections` — то же для `tm()`: ему хватает раздела, а не только листа.
  const used = new Set()
  const probes = []
  const sections = []
  const subtrees = new Set()
  const dynamic = []

  for (const dir of dirs) {
    for (const file of walk(dir)) {
      const ext = extname(file)
      if (!SOURCE_FILES.has(ext)) continue

      const code = readFileSync(file, 'utf8')
      const acc = { keys: new Set(), subtrees: new Set(), prefixes: new Set(), dynamic: [] }

      if (ext === '.vue') await extractFromVue(code, file, acc)
      else await extractFromScript(code, file, acc)

      const interpretations = key => [key, ...[...acc.prefixes].map(prefix => `${prefix}.${key}`)]

      for (const key of acc.keys) {
        const alternatives = interpretations(key)
        for (const alternative of alternatives) used.add(alternative)
        probes.push(alternatives)
      }
      for (const subtree of acc.subtrees) {
        const alternatives = interpretations(subtree)
        for (const alternative of alternatives) {
          used.add(alternative)
          subtrees.add(alternative)
        }
        sections.push(alternatives)
      }
      dynamic.push(...acc.dynamic)
    }
  }

  return { used, probes, sections, subtrees, dynamic }
}

// ---------------------------------------------------------------- вывод

function parseArgs(argv) {
  const sources = []
  const allow = new Set()
  const positional = []

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]

    if (arg === '--source' && argv[i + 1]) { sources.push(argv[++i]); continue }
    if (arg.startsWith('--source=')) { sources.push(arg.slice('--source='.length)); continue }
    if (arg === '--allow' && argv[i + 1]) { allow.add(argv[++i]); continue }
    if (arg.startsWith('--allow=')) { allow.add(arg.slice('--allow='.length)); continue }
    if (arg === '--strict') continue
    // Молча пропущенный флаг — это зелёный шаг CI, который ничего не проверил.
    if (arg.startsWith('--')) throw new Error(`Unknown option or missing value: ${arg}`)
    positional.push(arg)
  }

  return { messagesDir: positional[0], sources, allow, strict: argv.includes('--strict') }
}

async function run(argv) {
  const { messagesDir, sources, allow, strict } = parseArgs(argv)

  if (!messagesDir) {
    console.error('Usage: fint-i18n-check-messages <locales dir> [--source <dir>]… [--allow <key>]… [--strict]')
    return 1
  }

  const { locales, dotted } = readLocales(messagesDir)
  if (locales.size === 0) {
    console.error(`\u2717 ${messagesDir}: no locales found`)
    return 1
  }

  console.log(`Dictionaries: ${[...locales.keys()].join(', ')} (${relative(process.cwd(), messagesDir) || messagesDir})\n`)

  let failed = false

  const parity = checkLocaleParity(locales).filter(problem => !allow.has(problem.key))
  if (parity.length === 0) {
    console.log('\u2713 every key exists in every locale')
  }
  else {
    failed = true
    console.log(`\u2717 keys missing from some locales (${parity.length}):`)
    for (const { key, missing } of parity) console.log(`    ${key} — missing in: ${missing.join(', ')}`)
    console.log('    declare a deliberate asymmetry with --allow <key>')
  }

  const plurals = checkPluralCompleteness(locales)
  if (plurals.length === 0) {
    console.log('\u2713 plural form sets cover the categories of their locales')
  }
  else {
    failed = true
    console.log(`\u2717 incomplete plural form sets (${plurals.length}):`)
    for (const { locale, key, missing } of plurals) {
      console.log(`    ${locale}: ${key} — missing forms: ${missing.join(', ')}`)
    }
  }

  if (dotted.length > 0) {
    console.log(`! keys with a dot in the name (${dotted.length}) \u2014 t() reads the dot as nesting and never finds them:`)
    for (const entry of dotted) console.log(`    ${entry}`)
  }

  if (sources.length === 0) {
    console.log('\nNo sources given (--source) — the code checks were skipped.')
    return failed ? 1 : 0
  }

  const { used, probes, sections, subtrees, dynamic } = await extractUsedKeys(sources)

  const known = new Set()
  for (const tree of locales.values()) for (const key of collectMessageKeys(tree).keys()) known.add(key)

  const isSection = key => [...known].some(name => name.startsWith(`${key}.`))
  const missing = [...new Set([
    ...probes.filter(alternatives => !alternatives.some(key => known.has(key) || allow.has(key))),
    ...sections.filter(alternatives => !alternatives.some(key => known.has(key) || allow.has(key) || isSection(key))),
  ].map(alternatives => alternatives[0]))].sort()
  const covered = key => used.has(key) || [...subtrees].some(prefix => key.startsWith(`${prefix}.`))
  const unused = [...known].filter(key => !covered(key) && !allow.has(key)).sort()

  if (missing.length === 0) {
    console.log(`\u2713 every key used in code exists in the dictionaries (${probes.length + sections.length} checked)`)
  }
  else {
    failed = true
    console.log(`\u2717 keys used in code but missing from the dictionaries (${missing.length}):`)
    for (const key of missing) console.log(`    ${key}`)
  }

  // «Неиспользуемый» — вывод ненадёжный: ключ мог быть собран динамически.
  // Поэтому по умолчанию это отчёт, а не ошибка.
  if (unused.length === 0) {
    console.log('\u2713 no unused keys found')
  }
  else {
    console.log(`${strict ? '\u2717' : '?'} keys in the dictionaries but not found in code (${unused.length}):`)
    for (const key of unused) console.log(`    ${key}`)
    if (strict) failed = true
  }

  if (dynamic.length > 0) {
    console.log(`\n! keys assembled dynamically (${dynamic.length}) — the unused list is incomplete because of them:`)
    for (const entry of dynamic.slice(0, 10)) console.log(`    ${entry.replace(process.cwd() + sep, '')}`)
    if (dynamic.length > 10) console.log(`    …and ${dynamic.length - 10} more`)
  }

  return failed ? 1 : 0
}

// `exitCode`, а не `exit()`: тот обрывает вывод, который канал ещё не принял.
if (isEntry(import.meta.url)) {
  process.exitCode = await run(process.argv.slice(2)).catch((error) => {
    console.error(`✗ ${error.message}`)
    return 1
  })
}

export { collectMessageKeys, isPluralForms }
