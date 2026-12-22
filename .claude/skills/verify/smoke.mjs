// Путь пользователя по обеим витринам в настоящем Chrome. Запуск — в SKILL.md рядом.
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../../../', import.meta.url))
const out = resolve(process.argv[2] ?? mkdtempSync(join(tmpdir(), 'fint-verify-')))
const chrome = process.env.CHROME ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
const profile = mkdtempSync(join(tmpdir(), 'fint-chrome-'))
const children = []
let failed = 0

if (!existsSync(chrome)) {
  console.error(`Chrome не найден: ${chrome}. Задайте путь переменной CHROME.`)
  process.exit(1)
}
mkdirSync(out, { recursive: true })

const sleep = ms => new Promise(done => setTimeout(done, ms))

async function until(what, probe, timeout = 15000) {
  const deadline = Date.now() + timeout
  for (;;) {
    const value = await probe().catch(() => undefined)
    if (value) return value
    if (Date.now() > deadline) throw new Error(`не дождались: ${what}`)
    await sleep(50)
  }
}

const freePort = () => new Promise((done) => {
  const server = createServer().listen(0, '127.0.0.1', () => {
    const { port } = server.address()
    server.close(() => done(port))
  })
})

function run(command, args, env = {}) {
  const child = spawn(command, args, { cwd: root, env: { ...process.env, ...env }, stdio: 'ignore' })
  children.push(child)
  return child
}

const stepsOf = app => async (name, check) => {
  try {
    await check()
    console.log(`✓ ${app}: ${name}`)
  }
  catch (error) {
    failed++
    console.log(`✗ ${app}: ${name}\n    ${error.message}`)
  }
}

function equal(actual, expected) {
  if (JSON.stringify(actual) !== JSON.stringify(expected)) {
    throw new Error(`ожидали ${JSON.stringify(expected)}, получили ${JSON.stringify(actual)}`.slice(0, 600))
  }
}

/** Вкладка в отдельном контексте: своё хранилище, как у первого визита. */
async function openPage(debugPort, url, { before } = {}) {
  const { webSocketDebuggerUrl } = await (await fetch(`http://127.0.0.1:${debugPort}/json/version`)).json()
  const socket = new WebSocket(webSocketDebuggerUrl)
  await new Promise((done, fail) => { socket.onopen = done; socket.onerror = fail })

  const waiting = new Map()
  const errors = []
  // Порт HMR у SSR-сервера фиксированный: при запущенной рядом витрине клиент
  // Vite жалуется на сокет без конца, и к приложению это не относится.
  const report = (text) => {
    if (!/\[vite\]|@vite\/client/.test(text) && !errors.includes(text)) errors.push(text)
  }
  let id = 0
  let sessionId

  socket.onmessage = ({ data }) => {
    const message = JSON.parse(data)
    if (message.id) {
      const { done, fail } = waiting.get(message.id)
      waiting.delete(message.id)
      return message.error ? fail(new Error(message.error.message)) : done(message.result)
    }
    if (message.method === 'Runtime.exceptionThrown') {
      report(message.params.exceptionDetails.exception?.description ?? message.params.exceptionDetails.text)
    }
    if (message.method === 'Runtime.consoleAPICalled' && ['error', 'warning'].includes(message.params.type)) {
      report(message.params.args.map(arg => arg.value ?? arg.description).join(' '))
    }
  }

  const send = (method, params = {}) => new Promise((done, fail) => {
    waiting.set(++id, { done, fail })
    socket.send(JSON.stringify({ id, method, params, sessionId }))
  })

  const { browserContextId } = await send('Target.createBrowserContext')
  const { targetId } = await send('Target.createTarget', { url: 'about:blank', browserContextId })
  sessionId = (await send('Target.attachToTarget', { targetId, flatten: true })).sessionId
  await send('Runtime.enable')
  await send('Page.enable')
  await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false })
  if (before) await send('Page.addScriptToEvaluateOnNewDocument', { source: before })

  const page = {
    errors,
    send,
    async eval(expression) {
      const { result, exceptionDetails } = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })
      if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text)
      return result.value
    },
    async goto(target) {
      await send('Page.navigate', { url: target })
      await until(`приложение на ${target}`, () => page.eval(`
        location.href !== 'about:blank' && document.readyState === 'complete'
        && !!(window.$i18n = document.querySelector('#app')?.__vue_app__?.config.globalProperties.$i18n)
        && !!document.querySelector('h1')`))
    },
    // Кнопка ищется и в документе, и в теневом корне панели devtools.
    click: text => page.eval(`(() => {
      const scopes = [document, document.getElementById('fint-i18n-devtools')?.shadowRoot].filter(Boolean)
      const target = scopes.flatMap(scope => [...scope.querySelectorAll('button')])
        .find(button => button.textContent.trim().toLowerCase().startsWith(${JSON.stringify(text.toLowerCase())}))
      if (!target) throw new Error('нет кнопки: ' + ${JSON.stringify(text)})
      target.scrollIntoView({ block: 'center' })
      target.click()
    })()`),
    async shot(name) {
      await sleep(300)
      const { data } = await send('Page.captureScreenshot', { format: 'png' })
      writeFileSync(join(out, `${name}.png`), Buffer.from(data, 'base64'))
    },
    close: () => socket.close(),
  }

  await page.goto(url)
  return page
}

const panel = `document.getElementById('fint-i18n-devtools')?.shadowRoot`

async function playground(debugPort, port) {
  const step = stepsOf('playground')
  const url = `http://localhost:${port}/fint-i18n/`
  const page = await openPage(debugPort, url)
  await step('первый визит: английский, без ошибок в консоли', async () => {
    equal(await page.eval(`$i18n.locale.value`), 'en')
    await page.shot('playground-en')
    equal(page.errors, [])
  })

  await step('переключение на русский переводит страницу и переживает перезагрузку', async () => {
    const russian = `$i18n.locale.value === 'ru' && /[а-я]{4}/i.test(document.querySelector('main, #app').innerText)`
    await page.eval(`document.querySelector('[data-test=locale-ru]').click()`)
    await until('русский текст', () => page.eval(russian))
    await page.goto(url)
    await until('русский после перезагрузки', () => page.eval(russian))
    await page.shot('playground-ru')
  })

  await step('сохранённая ru-RU: регион остаётся, лишней кнопки языка нет, подсвечен RU', async () => {
    await page.eval(`$i18n.setLocale('ru-RU')`)
    await page.goto(url)
    await until('ru-RU после перезагрузки', () => page.eval(`$i18n.locale.value === 'ru-RU' && /[а-я]{4}/i.test(document.querySelector('#app').innerText)`))
    equal(await page.eval(`[...document.querySelectorAll('[data-test^="locale-"]')].map(b => b.innerText.trim() + (b.ariaPressed === 'true' ? '*' : ''))`), ['EN', 'RU*', 'ES'])
    await page.shot('playground-ru-RU')
  })

  await step('сырых ключей на экране нет ни в одной локали', async () => {
    for (const locale of await page.eval(`$i18n.getAvailableLocales()`)) {
      await page.eval(`$i18n.setLocale('${locale}')`)
      equal(await page.eval(`(document.querySelector('#app').innerText.match(/^ui\\.[\\w.]+$/gm) ?? [])`), [])
    }
  })

  await step('всё, что загружено кнопками, переходит на новый язык', async () => {
    await page.eval(`$i18n.setLocale('es')`)
    for (const button of ['load-articles', 'load-terms', 'load-lab', 'load-widgets', 'add-announce', 'inject-runtime']) {
      await page.eval(`document.querySelector('[data-test=${button}]').click()`)
    }
    const absent = (...texts) => page.eval(`(text => ${JSON.stringify(texts)}.filter(part => !text.includes(part)))(document.querySelector('#app').innerText)`)
    await until('блоки на испанском', async () => (await absent('Todos los términos', 'Entrega las traducciones', '¡Cargado con addLoaders()')).length === 0)
    await page.eval(`$i18n.setLocale('ru')`)
    equal(await absent('Все условия здесь.', 'Грузи переводы лениво', 'Загружено через addLoaders()'), [])
    equal(await page.eval(`document.querySelector('#app').innerText.split('\\n').includes('runtime.hello')`), false)
    await page.eval(`document.querySelector('[data-test=load-articles]').scrollIntoView()`)
    await page.shot('playground-buttons-ru')
  })

  await step('быстро туда и обратно: остаётся последний выбор', async () => {
    await page.eval(`$i18n.setLocale('en')`)
    // Новый блок, которого в es ещё нет, — переход обязан ждать загрузку.
    await page.eval(`(async () => {
      $i18n.addLoaders({ en: { slow: async () => ({ k: 'en' }) }, es: { slow: () => new Promise(r => setTimeout(r, 300, { k: 'es' })) } })
      $i18n.registerUsage('slow')
      await $i18n.loadBlock('slow')
      const away = $i18n.setLocale('es')
      await $i18n.setLocale('en')
      await away
    })()`)
    equal(await page.eval(`[$i18n.locale.value, $i18n.t('slow.k')]`), ['en', 'en'])
  })

  await step('два окна не гоняют язык друг другу', async () => {
    // Словари нужны заранее: с ними оба переключения укладываются в одну задачу,
    // и событие о первом приходит, когда второе уже случилось.
    for (const locale of ['ru', 'en', 'es']) await page.eval(`$i18n.setLocale('${locale}')`)
    await page.eval(`new Promise((done) => {
      const frame = document.body.appendChild(Object.assign(document.createElement('iframe'), { id: 'second', src: location.href }))
      const timer = setInterval(() => {
        const other = frame.contentDocument?.querySelector('#app')?.__vue_app__?.config.globalProperties.$i18n
        if (!other) return
        clearInterval(timer)
        window.$other = other
        window.$switches = [0, 0]
        $i18n.hooks.on('onLocaleChange', () => { $switches[0]++ })
        other.hooks.on('onLocaleChange', () => { $switches[1]++ })
        done()
      }, 50)
    })`)
    await until('второе окно на испанском', () => page.eval(`$other.locale.value === 'es'`))
    for (const locale of ['ru', 'en', 'es']) await page.eval(`$other.setLocale('${locale}')`)
    await sleep(500)
    await page.eval(`(async () => {
      $switches.fill(0)
      await $i18n.setLocale('ru')
      await $i18n.setLocale('en')
    })()`)
    await sleep(1000)
    equal(await page.eval(`[$i18n.locale.value, $other.locale.value, ...$switches]`), ['en', 'en', 2, 2])
    await page.eval(`document.getElementById('second').remove()`)
  })

  await step('хоткей панели работает в кириллической раскладке', async () => {
    const hotkey = () => page.send('Input.dispatchKeyEvent', { type: 'keyDown', modifiers: 1, key: 'ш', code: 'KeyI', windowsVirtualKeyCode: 73 })
    await until('панель', () => page.eval(`!!${panel}?.querySelector('.panel, .badge')`))
    const open = await page.eval(`!!${panel}.querySelector('.panel')`)
    await hotkey()
    await until('переключение панели', () => page.eval(`!!${panel}.querySelector('.panel') === ${!open}`))
    if (open) await hotkey()
    await until('панель открыта', () => page.eval(`!!${panel}.querySelector('.panel')`))
  })

  await step('метрики: счёт идёт, пока панель развёрнута, и снят после сворачивания', async () => {
    await page.click('metrics')
    equal(await page.eval(`$i18n.hooks.has('onTranslate')`), true)
    await page.shot('playground-metrics')
    await page.send('Input.dispatchKeyEvent', { type: 'keyDown', modifiers: 1, key: 'Dead', code: 'KeyI', windowsVirtualKeyCode: 73 })
    await until('подписка снята', () => page.eval(`!$i18n.hooks.has('onTranslate')`))
  })

  await step('сеть пропала: отказ загрузки виден, приложение живо, повтор помогает', async () => {
    const result = await page.eval(`(async () => {
      let online = false
      $i18n.addLoaders({ en: { flaky: async () => { if (!online) throw new Error('offline'); return { k: 'ok' } } } })
      const seen = []
      const off = $i18n.hooks.on('onError', ({ block }) => { seen.push(block) })
      const first = await $i18n.loadBlock('flaky').then(() => 'loaded', error => error.message)
      online = true
      await $i18n.loadBlock('flaky')
      off()
      return [first, seen, $i18n.t('flaky.k'), $i18n.t('ui.header.localeSwitcher') !== 'ui.header.localeSwitcher']
    })()`)
    equal(result, ['offline', ['flaky'], 'ok', true])
  })

  await step('эндпоинт dev-сервера отклоняет «простой» запрос чужой страницы', async () => {
    const response = await fetch(`http://localhost:${port}/__fint-i18n/messages`, {
      method: 'POST',
      headers: { 'content-type': 'text/plain' },
      body: '{"patch":{}}',
    })
    equal(response.status, 415)
  })
  page.close()

  await step('localStorage под запретом: страница открывается и переводит', async () => {
    const blocked = await openPage(debugPort, url, {
      before: `Object.defineProperty(window, 'localStorage', { get() { throw new DOMException('denied', 'SecurityError') } })`,
    })
    await blocked.eval(`document.querySelector('[data-test=locale-ru]').click()`)
    await until('русский', () => blocked.eval(`$i18n.locale.value === 'ru'`))
    blocked.close()
  })
}

async function ssr(debugPort, port) {
  const step = stepsOf('ssr')
  const page = await openPage(debugPort, `http://localhost:${port}/?locale=ru`)

  await step('сервер отдал готовый перевод, гидрация без расхождений', async () => {
    const html = await (await fetch(`http://localhost:${port}/?locale=ru`)).text()
    equal(/5\s*(<!--.*?-->)?\s*товаров/.test(html), true)
    await page.shot('ssr-ru')
    equal(page.errors, [])
  })

  await step('кнопка языка ведёт туда и обратно', async () => {
    const press = `document.querySelector('header button').click()`
    await page.eval(press)
    await until('английский', () => page.eval(`document.querySelector('h1').innerText === 'SSR playground'`))
    await page.eval(press)
    await until('русский', () => page.eval(`document.querySelector('h1').innerText === 'SSR-витрина'`))
  })

  await step('отложенный блок приезжает по клику', async () => {
    equal(await page.eval(`$i18n.isBlockLoaded('promo')`), false)
    await page.click('Load the section')
    await until('блок promo', () => page.eval(`$i18n.isBlockLoaded('promo')`))
    await page.shot('ssr-promo')
    equal(page.errors, [])
  })
  page.close()
}

try {
  const [debugPort, playgroundPort, ssrPort] = [await freePort(), await freePort(), await freePort()]

  run(chrome, ['--headless=new', `--remote-debugging-port=${debugPort}`, `--user-data-dir=${profile}`, '--no-first-run', '--lang=en-US', 'about:blank'])
  run(process.execPath, ['node_modules/vite/bin/vite.js', '--config', 'playground/vite.config.ts', '--port', String(playgroundPort), '--strictPort'])
  run(process.execPath, ['playground-ssr/server.mjs'], { PORT: String(ssrPort) })

  await Promise.all([
    until('Chrome', async () => (await fetch(`http://127.0.0.1:${debugPort}/json/version`)).ok),
    until('playground', async () => (await fetch(`http://localhost:${playgroundPort}/fint-i18n/`)).ok, 30000),
    until('playground-ssr', async () => (await fetch(`http://localhost:${ssrPort}/?locale=ru`)).ok, 30000),
  ])

  await Promise.all([playground(debugPort, playgroundPort), ssr(debugPort, ssrPort)])
}
catch (error) {
  failed++
  console.error(`\n✗ ${error.message}`)
}
finally {
  await Promise.all(children.map(child => new Promise((done) => {
    if (child.exitCode !== null) return done()
    child.once('exit', done)
    child.kill()
  })))
  rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
}

console.log(`\nСнимки: ${out}`)
process.exit(failed ? 1 : 0)
