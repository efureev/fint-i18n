import { computed, reactive, readonly, ref, shallowRef, type Ref, type ShallowRef, type WritableComputedRef } from 'vue'
import { compileTemplate, type MessageFunction } from './compiler'
import { HookManager, warn, type FintI18nHooks } from './hooks'
import { isBlockPattern, LocaleLoaderRegistry } from './loader-registry'
import { deepMerge, ensureBranch, getMessageValue, hasOwn, isMessageObject, mergeMessageValues } from './message-utils'
import { tagChain } from './negotiate'
import { compilePluralForms, isPluralForms } from './plural'
import { normalizeTranslateParams } from './translate-params'
import type { FintI18nOptions, FintI18nPlugin, Locale, LocaleBlockLoader, LocaleLoaderSource, MessageKey, MessageNamespace, MessageSchema, MessageSchemaConstraint, MessageValue, RetryOptions, TranslateOptions } from './types'

function rootSegment(key: string): string {
  const dot = key.indexOf('.')
  return dot === -1 ? key : key.slice(0, dot)
}

/** Лежат ли блоки в одном поддереве: совпадают либо один вложен в другой. */
function sharesSubtree(a: string, b: string): boolean {
  return a === b || a.startsWith(`${b}.`) || b.startsWith(`${a}.`)
}

const DEFAULT_RETRY_ATTEMPTS = 3

/** 100, 200, 400… — экспоненциальная пауза по умолчанию. */
function defaultBackoff(attempt: number): number {
  return 100 * 2 ** (attempt - 1)
}

const MAX_TIMEOUT = 2 ** 31 - 1

function wait(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms))
}

/**
 * Ограничение ожидания. Таймер обязательно снимается: незакрытый `setTimeout`
 * держит процесс живым, и на сервере это заметно сразу.
 */
function withTimeout<T>(promise: Promise<T>, ms?: number): Promise<T> {
  // Задержку больше 32 бит `setTimeout` принимает за 1 мс, и `Infinity` тоже.
  if (!ms || ms > MAX_TIMEOUT) return promise

  let timer: ReturnType<typeof setTimeout> | undefined

  return Promise.race([
    promise,
    new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(`[fint-i18n] Loader timed out after ${ms}ms`)), ms)
    }),
  ]).finally(() => clearTimeout(timer))
}

/**
 * Модуль ли вернул лоадер. Одного поля `default` мало: такой ключ бывает и в
 * самом словаре. Не все сборщики ставят на модуль метку, но выдают его иначе:
 * нет прототипа (rollup) либо `default` — геттер или поле только для чтения
 * (esbuild, TypeScript в CommonJS). У `JSON.parse` не бывает ни того, ни другого.
 */
function isModule(value: any): value is { default: MessageValue } {
  return !!value && typeof value === 'object' && !!value.default && (
    value[Symbol.toStringTag] === 'Module'
    || value.__esModule
    || !Object.getPrototypeOf(value)
    || !Object.getOwnPropertyDescriptor(value, 'default')?.writable
    || Object.keys(value).length === 1
  )
}

export class FintI18n<Schema extends MessageSchemaConstraint = any> {
  /**
   * Текущая локаль. Чтение реактивно.
   * Прямая запись в `.value` устарела: она делегирует в `setLocale()` —
   * используйте `setLocale()` напрямую.
   */
  public readonly locale: WritableComputedRef<Locale>
  public fallbackLocale: Locale
  private readonly messagesStore: Record<Locale, any> = reactive({})
  /** Read-only представление словарей. Изменение — только через `mergeMessages()`. */
  public readonly messages: Readonly<Record<Locale, MessageSchema>> = readonly(this.messagesStore)
  private readonly localeRef: Ref<Locale>
  private readonly preloadFallback: boolean
  private readonly unloadUnusedBlocks: boolean
  private readonly retry?: RetryOptions
  private compiledMessages: Record<Locale, Record<string, MessageFunction>> = Object.create(null)
  /**
   * Версия кэша компиляции. Сам кэш — обычный объект, поэтому эффект, чей
   * первый рендер попал в прогретый кэш, не подписывается ни на одно сообщение:
   * до реактивного стора чтение просто не доходит. Версия и есть та
   * зависимость, которую такому эффекту нечем больше заменить.
   */
  private readonly compiledVersion: ShallowRef<number> = shallowRef(0)
  // Индекс «локаль → корневой блок → его скомпилированные ключи».
  // Существует только ради адресной инвалидации, на чтение перевода не влияет.
  private compiledKeysByRoot: Map<Locale, Map<string, Set<string>>> = new Map()
  private readonly loaderRegistry: LocaleLoaderRegistry
  /**
   * Локали реестра лоадеров, вынесенные в реактивную ссылку. Сам реестр —
   * обычный объект, поэтому без неё `addLoaders()` не пересчитывал бы
   * `computed` над списком локалей.
   */
  private readonly knownLocalesRef: ShallowRef<readonly Locale[]>
  private loadingBlocks: Map<string, Promise<boolean>> = new Map()
  private loadedBlocks: Map<Locale, Set<string>> = new Map()
  private blockUsageCounters: Map<string, number> = new Map()
  /**
   * Блоки, загруженные без регистрации: вручную или гидрацией. Кто их читает,
   * неизвестно, поэтому при выгрузке они считаются используемыми — пока блок не
   * зарегистрируют под его собственным именем: дальше за ним следит счётчик.
   */
  private unownedBlocks: Set<string> = new Set()
  // Кэш развёртки wildcard-паттернов: pattern → конкретные имена блоков.
  // Сбрасывается при регистрации новых лоадеров через addLoaders().
  private patternExpansionCache: Map<string, string[]> = new Map()
  /**
   * Развёртки, под которыми паттерн уже зарегистрирован, в порядке регистрации.
   * Снимать нужно ровно их: `addLoaders()` между регистрацией и снятием меняет
   * развёртку, и снятие по новой списало бы чужие использования.
   */
  private patternUsages: Map<string, string[][]> = new Map()
  private pendingUsedBlockLoads: Map<Locale, Promise<string>> = new Map()
  // Монотонный счётчик переключений локали: при конкурентных setLocale()
  // применяется только последний запрошенный переход.
  private localeEpoch = 0
  private localeSwitchPending = false
  private missingKeyReported: Set<string> = new Set()
  private localeSetterWarned = false
  private disposed = false
  private readonly installedPlugins: FintI18nPlugin[] = []

  public hooks = new HookManager()

  constructor(options: FintI18nOptions) {
    this.localeRef = ref(options.locale)
    this.locale = computed({
      get: () => this.localeRef.value,
      set: (value: Locale) => {
        if (!this.localeSetterWarned) {
          this.localeSetterWarned = true
          warn(
            this.hooks,
            'deprecated-locale-setter',
            'Direct assignment to `locale.value` is deprecated, use `setLocale()` instead',
          )
        }
        void this.setLocale(value)
      },
    })
    this.fallbackLocale = options.fallbackLocale || ''
    this.preloadFallback = options.preloadFallback ?? false
    this.unloadUnusedBlocks = options.unloadUnusedBlocks ?? false
    this.retry = options.retry
    this.loaderRegistry = new LocaleLoaderRegistry(options.loaders)
    this.knownLocalesRef = shallowRef(this.loaderRegistry.getKnownLocales())

    if (options.plugins) {
      options.plugins.forEach((p) => {
        p.install(this)
        this.installedPlugins.push(p)
      })
    }

    this.hooks.emitSync('afterInit', undefined)
  }

  /**
   * Освободить инстанс: снять плагины и все подписки, очистить словари,
   * кэши компиляции и учёт блоков.
   *
   * После вызова `t()` возвращает ключи — сообщений больше нет. Загрузки,
   * запущенные до вызова, домержиться уже не смогут: инстанс помечен
   * освобождённым, и их результат отбрасывается.
   */
  public dispose = (): void => {
    this.disposed = true

    // Плагины снимаются до `hooks.clear()`, чтобы их `uninstall` отработал
    // штатно, а не по уже пустому реестру подписок.
    for (const plugin of this.installedPlugins) {
      plugin.uninstall?.(this)
    }
    this.installedPlugins.length = 0
    this.hooks.clear()

    // `messagesStore` реактивен и наружу отдан как `readonly`, поэтому
    // очищается по ключам, а не переприсваиванием.
    for (const locale in this.messagesStore) {
      delete this.messagesStore[locale]
    }

    this.compiledMessages = Object.create(null)
    this.compiledKeysByRoot.clear()
    this.loadedBlocks.clear()
    this.loadingBlocks.clear()
    this.pendingUsedBlockLoads.clear()
    this.blockUsageCounters.clear()
    this.unownedBlocks.clear()
    this.patternExpansionCache.clear()
    this.patternUsages.clear()
    this.missingKeyReported.clear()
  }

  /**
   * Зарегистрировать дополнительные лоадеры после создания инстанса
   * (микрофронтенды, динамически подключаемые модули).
   */
  public addLoaders = (source: LocaleLoaderSource): void => {
    this.loaderRegistry.add(source)
    this.patternExpansionCache.clear()
    this.knownLocalesRef.value = this.loaderRegistry.getKnownLocales()
  }

  /** Локали, известные из зарегистрированных лоадеров. Чтение реактивно. */
  public getKnownLocales = (): readonly Locale[] => this.knownLocalesRef.value

  /**
   * Локали, на которые вообще можно переключиться: объединение
   * зарегистрированных лоадеров и локалей, для которых сообщения уже
   * смержены. Отличается от `getKnownLocales()` ровно этим вторым слагаемым —
   * приложение, задающее словари через `mergeMessages()`, лоадеров не имеет.
   *
   * Регион, который обслуживают лоадеры базовой локали, отдельно не называется:
   * загрузка блока для `ru-RU` добавила бы в переключатель второй русский.
   *
   * Чтение реактивно: вызов внутри `computed`/рендера пересчитается, когда
   * появится новая локаль.
   */
  public getAvailableLocales = (): Locale[] => {
    const known = this.knownLocalesRef.value
    const merged = Object.keys(this.messagesStore).filter(locale => !tagChain(locale).some(tag => known.includes(tag)))

    return [...known, ...merged]
  }

  /**
   * Есть ли перевод для ключа. Единственный честный способ это спросить:
   * сравнение `t(key) !== key` врёт на сообщении, значение которого совпадает
   * с его собственным ключом.
   *
   * Без явной локали проверяется то же, что разрешил бы `t()`: текущая локаль,
   * затем `fallbackLocale`.
   */
  public te = (key: MessageKey<Schema>, locale?: Locale): boolean => {
    if (locale !== undefined) return this.hasMessage(locale, key)

    const current = this.localeRef.value
    if (this.hasMessage(current, key)) return true

    return Boolean(this.fallbackLocale)
      && this.fallbackLocale !== current
      && this.hasMessage(this.fallbackLocale, key)
  }

  /**
   * Сырое поддерево сообщений — когда переводы нужны как данные: пункты меню,
   * колонки таблицы, списки.
   *
   * Отдаётся `readonly`: мутация в обход `mergeMessages()` не инвалидировала бы
   * кэш компиляции. Для листа возвращается `undefined` — лист читается через
   * `t()`; набор плюральных форм тоже лист, хотя и объект.
   */
  public tm = (key: MessageNamespace<Schema>, locale?: Locale): Readonly<MessageSchema> | undefined => {
    const subtree = locale !== undefined
      ? this.subtree(locale, key)
      : this.subtree(this.localeRef.value, key)
        ?? (this.fallbackLocale && this.fallbackLocale !== this.localeRef.value
          ? this.subtree(this.fallbackLocale, key)
          : undefined)

    return subtree && readonly(subtree)
  }

  private subtree = (locale: Locale, key: string): MessageSchema | undefined => {
    const messages = this.messagesStore[locale]
    if (!messages) return undefined

    const value = getMessageValue(messages, key)

    return isMessageObject(value) && !isPluralForms(value) ? value : undefined
  }

  /**
   * Разрешим ли ключ в этой локали. Правила приёма значения обязаны совпадать
   * с `resolve()`, иначе `te()` и `t()` разошлись бы в ответах.
   */
  private hasMessage = (locale: Locale, key: string): boolean => {
    void this.compiledVersion.value

    if (this.compiledMessages[locale]?.[key]) return true

    const messages = this.messagesStore[locale]
    if (!messages) return false

    const value = getMessageValue(messages, key)

    return value != null && (typeof value !== 'object' || isPluralForms(value))
  }

  public t = (key: MessageKey<Schema>, params?: Record<string, any>, options?: TranslateOptions): string => {
    const locale = this.localeRef.value
    const cleanParams = normalizeTranslateParams(params)

    const payload: Parameters<FintI18nHooks['onTranslate']>[0] = {
      key,
      params: cleanParams,
      result: this.resolve(locale, key, cleanParams),
    }

    if (payload.result === undefined) {
      const fallbackLocale = options?.fallbackLocale || this.fallbackLocale
      if (fallbackLocale && fallbackLocale !== locale) {
        payload.result = this.resolve(fallbackLocale, key, cleanParams)
        if (payload.result !== undefined) payload.fallbackLocale = fallbackLocale
      }
    }

    const data = this.hooks.emitSync('onTranslate', payload)

    // После `onTranslate`: подписчик мог найти перевод на текущем языке.
    if (data.fallbackLocale) {
      this.hooks.emitSync('onFallback', { key, locale, fallbackLocale: data.fallbackLocale })
    }

    if (data.result === undefined) {
      this.reportMissingKey(key, locale)
      return key
    }

    return data.result
  }

  private reportMissingKey = (key: string, locale: Locale) => {
    const dedupeKey = `${locale}:${key}`
    if (this.missingKeyReported.has(dedupeKey)) return
    this.missingKeyReported.add(dedupeKey)

    void this.hooks.emit('onMissingKey', { key, locale }, true)
  }

  private reportError = (error: unknown, context: { block?: string, locale?: Locale } = {}) => {
    if (this.hooks.has('onError')) {
      void this.hooks.emit('onError', { error, ...context }, true)
    }
    else {
      console.error('[fint-i18n] Unhandled error:', error, context)
    }
  }

  private resolve = (locale: Locale, key: string, params?: Record<string, any>): string | undefined => {
    // Версия читается до ветвления, а не только на попадании в кэш. Иначе
    // эффект, чей последний рендер пришёлся на промах, подписан на стор, но не
    // на инвалидацию, — и следующая инвалидация до него не доходит. На горячем
    // пути это ничего не добавляет: попадание читало версию и раньше.
    void this.compiledVersion.value

    const compiled = this.compiledMessages[locale]?.[key]
    if (compiled) {
      return compiled(params)
    }

    const messages = this.messagesStore[locale]
    if (!messages) return undefined

    const current = getMessageValue(messages, key)
    let fn: MessageFunction

    if (typeof current === 'string') fn = compileTemplate(current)
    else if (typeof current === 'function') fn = current as MessageFunction
    // Набор форм компилируется под правила той локали, из которой пришёл, —
    // сообщение и его грамматика едут вместе.
    else if (isPluralForms(current)) fn = compilePluralForms(current, locale)
    else return current == null || typeof current === 'object' ? undefined : String(current)

    this.setCompiled(locale, key, fn)

    return fn(params)
  }

  private setCompiled = (locale: Locale, key: string, fn: MessageFunction) => {
    if (!this.compiledMessages[locale]) this.compiledMessages[locale] = Object.create(null)
    this.compiledMessages[locale][key] = fn

    let roots = this.compiledKeysByRoot.get(locale)
    if (!roots) {
      roots = new Map()
      this.compiledKeysByRoot.set(locale, roots)
    }

    const root = rootSegment(key)
    let keys = roots.get(root)
    if (!keys) {
      keys = new Set()
      roots.set(root, keys)
    }

    keys.add(key)
  }

  /**
   * Инвалидировать кэш компиляции для поддерева блока: сам блок, все вложенные
   * ключи и ключи выше по пути — запись `files.other` меняет набор форм `files`.
   *
   * Вызывается строго после изменения словаря: синхронный эффект, разбуженный
   * раньше, перечитал бы старое сообщение и вернул его в кэш.
   *
   * Обходится не весь словарь локали, а только ключи одного корневого блока:
   * иначе каждая загрузка блока стоила бы прохода по всем скомпилированным
   * ключам приложения.
   */
  private invalidateCompiled = (locale: Locale, blockName: string) => {
    const compiled = this.compiledMessages[locale]
    if (!compiled) return

    const keys = this.compiledKeysByRoot.get(locale)?.get(rootSegment(blockName))
    if (!keys) return

    const prefix = `${blockName}.`
    let removed = false
    for (const key of keys) {
      if (key === blockName || key.startsWith(prefix) || blockName.startsWith(`${key}.`)) {
        delete compiled[key]
        keys.delete(key)
        removed = true
      }
    }

    // Инкремент только при реальном удалении. Первая загрузка блока
    // компилировать ещё нечего не успела, и перерисовывать по ней всё
    // приложение было бы платой ни за что.
    if (removed) this.compiledVersion.value++
  }

  /**
   * Развернуть wildcard-паттерн в список конкретных имён блоков.
   * Результат кэшируется по строке паттерна; кэш сбрасывается в addLoaders().
   * Не-паттерны возвращают пустой массив.
   */
  private expandPattern = (pattern: string): string[] => {
    const cached = this.patternExpansionCache.get(pattern)
    if (cached) return cached

    const expanded = this.loaderRegistry.expandPattern(pattern)
    this.patternExpansionCache.set(pattern, expanded)
    return expanded
  }

  public loadBlock = async (blockName: string, locale?: Locale): Promise<void> => {
    if (this.disposed) return

    const targetLocale = locale || this.localeRef.value

    // Wildcard-паттерн: разворачиваем и грузим конкретные блоки параллельно.
    if (isBlockPattern(blockName)) {
      const expanded = this.expandPattern(blockName)
      if (expanded.length === 0) {
        warn(
          this.hooks,
          'pattern-no-match',
          `Pattern "${blockName}" did not match any registered block (locale "${targetLocale}")`,
          { pattern: blockName, locale: targetLocale },
        )
        return
      }
      await Promise.all(expanded.map(name => this.loadBlock(name, targetLocale)))
      return
    }

    this.markUnowned(blockName)

    const jobs = [this.loadConcreteBlock(blockName, targetLocale)]
    if (this.preloadFallback && this.fallbackLocale && this.fallbackLocale !== targetLocale) {
      // Пока есть основной словарь, отказ запасного загрузку не срывает: в
      // `onError` он уже ушёл.
      jobs.push(this.loadConcreteBlock(blockName, this.fallbackLocale).catch((error) => {
        if (!this.loaderRegistry.resolve(targetLocale, blockName)) throw error
      }))
    }

    try {
      await Promise.all(jobs)
    }
    finally {
      this.forgetUnowned()
    }
  }

  /**
   * Вызов лоадера с повторами. Повторяется именно лоадер, а не блок целиком:
   * данные соседних лоадеров того же блока уже смержены и переделывать их
   * незачем.
   *
   * Повторы живут **внутри** промиса блока, поэтому запись в `loadingBlocks`
   * не меняется. Иначе конкурентные `loadBlock` разъехались бы по разным
   * попыткам и дедупликация сломалась бы.
   */
  private runLoader = async (loader: LocaleBlockLoader, block: string, locale: Locale) => {
    const retry = this.retry
    const attempts = Math.max(1, retry ? retry.attempts ?? DEFAULT_RETRY_ATTEMPTS : 1)
    let lastError: unknown

    for (let attempt = 1; attempt <= attempts; attempt++) {
      // Инстанс освободили между попытками — продолжать нечего.
      if (this.disposed) return undefined

      try {
        return await withTimeout(loader(), retry?.timeout)
      }
      catch (error) {
        lastError = error
        if (attempt === attempts) break

        this.hooks.emitSync('onRetry', { block, locale, attempt, error })
        await wait((retry?.backoff ?? defaultBackoff)(attempt))
      }
    }

    throw lastError
  }

  // Не `async`: промис обязан попасть в `loadingBlocks` до первого `await`,
  // иначе конкурентные вызовы успевают пройти проверку и грузят блок повторно.
  private loadConcreteBlock = (blockName: string, targetLocale: Locale, announced = false): Promise<void> => {
    if (this.disposed || this.isBlockLoaded(blockName, targetLocale)) return Promise.resolve()

    // Ключ — по фактически загружаемому блоку, а не по запрошенному имени:
    // `pages.a` и `pages.b` без своих лоадеров ждут один и тот же лоадер `pages`.
    const servedBy = this.loaderRegistry.resolve(targetLocale, blockName)?.resolvedBlockName
    const resolvedName = servedBy ?? blockName
    const loadKey = `${targetLocale}:${resolvedName}`

    const pending = this.loadingBlocks.get(loadKey)
    const loading = pending ?? this.startLoading(loadKey, resolvedName, blockName, targetLocale, announced)

    // `addLoaders()` мог дать запрошенному имени лоадер ближе — до запуска
    // лоадера предка или пока тот работал. Предок такой блок не заменяет.
    return loading.then((started) => {
      const current = this.loaderRegistry.resolve(targetLocale, blockName)?.resolvedBlockName
      if (started && (servedBy === undefined || current === servedBy)) return undefined

      return this.loadConcreteBlock(blockName, targetLocale, !started && !pending)
    })
  }

  /**
   * `false` — за время `beforeLoadBlock` блок стал обслуживать другой лоадер, и
   * под этим ключом ничего не загружено: каждый ожидающий повторяет запрос под
   * своим именем. Для начавшего загрузку хук при этом уже отработал.
   */
  private startLoading = (
    loadKey: string,
    resolvedName: string,
    blockName: string,
    targetLocale: Locale,
    announced: boolean,
  ): Promise<boolean> => {
    const promise = (async () => {
      try {
        await (announced ? undefined : this.hooks.emit('beforeLoadBlock', { block: blockName, locale: targetLocale }))

        const resolvedLoaders = this.loaderRegistry.resolve(targetLocale, blockName)
        if (resolvedLoaders && resolvedLoaders.resolvedBlockName !== resolvedName) return false

        if (!resolvedLoaders) {
          warn(
            this.hooks,
            'no-loader',
            `No loader for block "${blockName}" in locale "${targetLocale}"`,
            { block: blockName, locale: targetLocale },
          )
          return true
        }

        let loadedMessages: MessageValue | undefined

        for (const loader of resolvedLoaders.loaders) {
          const module = await this.runLoader(loader, blockName, targetLocale)

          // Инстанс освободили, пока лоадер отрабатывал: домерживать некуда,
          // иначе `dispose()` оставлял бы после себя воскресший словарь.
          if (this.disposed) return true

          const messages = (isModule(module) ? module.default : module) as MessageValue

          this.mergeMessages(targetLocale, resolvedLoaders.resolvedBlockName, messages)
          loadedMessages = loadedMessages === undefined
            ? messages
            : mergeMessageValues(loadedMessages, messages)
        }

        this.setBlockLoaded(resolvedLoaders.resolvedBlockName, targetLocale)

        // Блок уже загружен, и ошибка подписчика отказом загрузки не становится.
        await this.hooks.emit('afterLoadBlock', {
          block: resolvedLoaders.resolvedBlockName,
          locale: targetLocale,
          messages: loadedMessages,
        }, true)

        return true
      }
      catch (error) {
        // Единственная воронка отказов загрузки: сюда сходятся все пути, каким
        // бы вызовом загрузка ни была начата. Репорт в вызывающих дал бы дубль.
        this.reportError(error, { block: blockName, locale: targetLocale })
        throw error
      }
      finally {
        this.loadingBlocks.delete(loadKey)
        // Последний потребитель мог уйти, пока блок грузился.
        if (this.unloadUnusedBlocks) this.releaseBlock(blockName)
      }
    })()

    this.loadingBlocks.set(loadKey, promise)
    return promise
  }

  public mergeMessages = (locale: Locale, blockName: string, messages: MessageValue) => {
    const path = blockName.split('.')
    const leaf = path.pop()!

    let target = ensureBranch(this.messagesStore, locale)
    for (const segment of path) target = ensureBranch(target, segment)

    if (isMessageObject(messages)) deepMerge(ensureBranch(target, leaf), messages)
    else target[leaf] = messages

    this.invalidateCompiled(locale, blockName)
  }

  /**
   * Фактически загруженные блоки по локалям — то, что нужно перенести
   * с сервера на клиент, чтобы тот не грузил их заново.
   */
  public getLoadedBlocks = (): Record<Locale, string[]> => {
    const result: Record<Locale, string[]> = {}

    for (const [locale, blocks] of this.loadedBlocks) {
      if (blocks.size > 0) result[locale] = [...blocks]
    }

    return result
  }

  /**
   * Загружен ли блок — сам либо вместе с предком.
   *
   * Подъём к предкам останавливается на блоке, чей лоадер обслужил бы запрос:
   * раз он не отмечен загруженным, то ещё не отрабатывал, и загруженный предок
   * выше его не заменяет.
   */
  public isBlockLoaded = (blockName: string, locale?: Locale): boolean => {
    const targetLocale = locale || this.localeRef.value

    if (isBlockPattern(blockName)) {
      const names = this.expandPattern(blockName)
      return names.length > 0 && names.every(name => this.isBlockLoaded(name, targetLocale))
    }

    const loaded = this.loadedBlocks.get(targetLocale)
    if (!loaded) return false
    if (loaded.has(blockName)) return true

    const served = this.loaderRegistry.resolve(targetLocale, blockName)?.resolvedBlockName

    for (let name = blockName; ; name = name.slice(0, name.lastIndexOf('.'))) {
      if (loaded.has(name)) return true
      if (name === served || !name.includes('.')) return false
    }
  }

  public markBlockLoaded = (blockName: string, locale: Locale) => {
    this.markUnowned(blockName)
    this.setBlockLoaded(blockName, locale)
  }

  private setBlockLoaded = (blockName: string, locale: Locale) => {
    if (!this.loadedBlocks.has(locale)) {
      this.loadedBlocks.set(locale, new Set())
    }
    this.loadedBlocks.get(locale)!.add(blockName)
    // Появились новые сообщения — ключи могли перестать быть missing.
    this.missingKeyReported.clear()
  }

  public loadUsedBlocks = (locale: Locale): Promise<void> => this.settleUsedBlocks(locale)

  /**
   * `onSettled` зовётся в том же такте, в котором набор признан загруженным:
   * между концом загрузки и продолжением после `await` успел бы
   * зарегистрироваться ещё один блок, и догрузить его было бы некому.
   */
  private settleUsedBlocks = async (locale: Locale, onSettled?: () => void): Promise<void> => {
    // Цикл до сходимости: блоки, зарегистрированные во время текущей
    // загрузки, догружаются следующей итерацией, а не теряются.
    let previousSnapshot = ''

    for (;;) {
      const pendingLoad = this.pendingUsedBlockLoads.get(locale)
      if (pendingLoad) {
        // Этот набор уже пробовали: повторять его отказ ожидающему незачем.
        previousSnapshot = await pendingLoad
        continue
      }

      const blocks: string[] = []
      for (const [blockName, count] of this.blockUsageCounters.entries()) {
        if (count > 0 && !this.isBlockLoaded(blockName, locale)) {
          blocks.push(blockName)
        }
      }

      // Защита от вечного цикла: если после загрузки набор не изменился
      // (например, блок стабильно падает и не помечается загруженным) — выходим.
      const snapshot = blocks.join(',')
      if (!snapshot || snapshot === previousSnapshot) return onSettled?.()
      previousSnapshot = snapshot

      // Ошибка одного блока не должна отменять загрузку остальных. Репортить
      // её здесь не нужно: это уже сделал `loadConcreteBlock`, а второй репорт
      // приходил бы подписчику `onError` дублем.
      const loadPromise = (async () => {
        await Promise.allSettled(blocks.map(blockName => this.loadBlock(blockName, locale)))
        return snapshot
      })()

      this.pendingUsedBlockLoads.set(locale, loadPromise)

      try {
        await loadPromise
      }
      finally {
        this.pendingUsedBlockLoads.delete(locale)
      }
    }
  }

  private hasUnloadedUsedBlocks = (locale: Locale): boolean => {
    if (this.pendingUsedBlockLoads.has(locale)) return true
    for (const [blockName, count] of this.blockUsageCounters.entries()) {
      if (count > 0 && !this.isBlockLoaded(blockName, locale)) return true
    }
    return false
  }

  public setLocale = async (newLocale: Locale): Promise<void> => {
    const previous = this.localeRef.value

    // Эпоха двигается до проверки на совпадение: возврат к текущей локали тоже
    // запрос, и он обязан отменить переход, который ещё грузит блоки.
    const epoch = ++this.localeEpoch
    if (previous === newLocale) {
      // Тот, кто зеркалит локаль наружу, мог уже показать отменённую — например
      // vue-i18n, с которого переход и начался. Сигнал возвращает его назад.
      if (this.localeSwitchPending) {
        this.localeSwitchPending = false
        this.hooks.emitSync('onLocaleChange', { locale: newLocale, previous })
      }
      return
    }

    const apply = () => {
      // Пока грузились блоки, запросили другой переход — этот устарел.
      if (epoch !== this.localeEpoch) return

      this.localeSwitchPending = false
      this.localeRef.value = newLocale
      this.missingKeyReported.clear()
      this.hooks.emitSync('onLocaleChange', { locale: newLocale, previous })
    }

    // Догружаем блоки ДО переключения, чтобы не показывать сырые ключи.
    // Если догружать нечего — локаль применяется синхронно (до первого await).
    if (!this.hasUnloadedUsedBlocks(newLocale)) return apply()

    this.localeSwitchPending = true
    await this.settleUsedBlocks(newLocale, apply)
  }

  /**
   * Зарегистрировать использование блока.
   *
   * Поддерживается wildcard-паттерн (`prefix.*`, `prefix.**`) — он разворачивается в
   * конкретные имена зарегистрированных блоков (один раз, с кэшированием), и счётчик
   * увеличивается для каждого из них. Если паттерн не дал совпадений — выводится warning.
   */
  public registerUsage = (blockName: string) => {
    if (isBlockPattern(blockName)) {
      const expanded = this.expandPattern(blockName)
      if (expanded.length === 0) {
        warn(
          this.hooks,
          'pattern-no-match',
          `Pattern "${blockName}" did not match any registered block`,
          { pattern: blockName },
        )
      }

      const usages = this.patternUsages.get(blockName)
      if (usages) usages.push(expanded)
      else this.patternUsages.set(blockName, [expanded])

      expanded.forEach(this.incrementUsage)
      return
    }

    this.incrementUsage(blockName)
  }

  public registerBlocks = (blockNames: readonly string[]) => {
    for (let i = 0; i < blockNames.length; i++) {
      this.registerUsage(blockNames[i])
    }
  }

  /**
   * Снять регистрацию использования блока. Для wildcard-паттерна снимаются
   * счётчики ровно тех блоков, на которые он раскрылся при регистрации.
   */
  public unregisterUsage = (blockName: string) => {
    if (isBlockPattern(blockName)) {
      // Первой снимается самая ранняя развёртка: лоадеры только добавляются,
      // поэтому она наименьшая, и чужой счётчик раньше времени не обнулится.
      this.patternUsages.get(blockName)?.shift()?.forEach(this.decrementUsage)
      return
    }

    this.decrementUsage(blockName)
  }

  private incrementUsage = (blockName: string) => {
    const count = this.blockUsageCounters.get(blockName) || 0
    this.blockUsageCounters.set(blockName, count + 1)
    this.unownedBlocks.delete(blockName)
  }

  private decrementUsage = (blockName: string) => {
    const count = this.blockUsageCounters.get(blockName)
    if (!count) return

    if (count > 1) {
      this.blockUsageCounters.set(blockName, count - 1)
      return
    }

    this.blockUsageCounters.delete(blockName)
    if (this.unloadUnusedBlocks) this.releaseBlock(blockName)
  }

  /**
   * Выгрузить неиспользуемый блок во всех локалях — вместе со всем поддеревом,
   * в котором он лежит.
   *
   * Блоки одного поддерева выгрузить порознь нельзя: словарь не помнит, чей
   * лоадер принёс ключ, и предок остался бы «загруженным» с дырой на месте
   * потомка. Поэтому выгружается самый верхний загруженный блок, и только когда
   * в его поддереве и выше по пути никому ничего не нужно: лишний килобайт
   * дешевле сырых ключей на экране.
   */
  private releaseBlock = (blockName: string): void => {
    const inUse = [...this.blockUsageCounters.keys(), ...this.unownedBlocks]

    for (const [locale, loaded] of this.loadedBlocks) {
      const names = [...loaded]
      const roots = names.filter(name =>
        sharesSubtree(name, blockName) && !names.some(other => name.startsWith(`${other}.`)))

      for (const root of roots) {
        if (!inUse.some(name => sharesSubtree(name, root))) this.unloadBlock(root, locale)
      }
    }
  }

  /**
   * Выгрузить блок из памяти: удалить поддерево сообщений, инвалидировать
   * кэш компиляции и сбросить отметку о загрузке (следующий `loadBlock`
   * загрузит блок заново).
   *
   * Вместе с поддеревом снимаются отметки вложенных блоков: их сообщения
   * удалены тоже.
   *
   * Ограничение: если блок был загружен через родительский лоадер
   * (например, `pages.articles` резолвится в `pages`), выгружать нужно
   * по имени загруженного (родительского) блока.
   */
  public unloadBlock = (blockName: string, locale?: Locale): void => {
    const targetLocale = locale || this.localeRef.value

    const localeMessages = this.messagesStore[targetLocale]
    if (localeMessages) {
      const path = blockName.split('.')
      let target: any = localeMessages
      for (let i = 0; i < path.length - 1 && target; i++) {
        target = typeof target === 'object' && hasOwn(target, path[i]) ? target[path[i]] : undefined
      }
      if (target && typeof target === 'object') {
        delete target[path[path.length - 1]]
      }
    }

    this.invalidateCompiled(targetLocale, blockName)

    const loaded = this.loadedBlocks.get(targetLocale)
    for (const name of loaded ?? []) {
      if (name === blockName || name.startsWith(`${blockName}.`)) loaded!.delete(name)
    }
    this.forgetUnowned()
  }

  /** Без автовыгрузки отметки никто не читает, а обход их не бесплатен. */
  private markUnowned = (blockName: string): void => {
    if (this.unloadUnusedBlocks && !this.blockUsageCounters.has(blockName)) this.unownedBlocks.add(blockName)
  }

  /**
   * Снять отметки с блоков, которых больше нет: выгружены во всех локалях либо
   * загрузка не удалась. Иначе они держали бы в памяти соседей по поддереву.
   */
  private forgetUnowned = (): void => {
    if (!this.unownedBlocks.size) return

    const loading = [...this.loadingBlocks.keys()].map(key => key.slice(key.indexOf(':') + 1))

    for (const name of this.unownedBlocks) {
      const alive = loading.some(other => sharesSubtree(other, name))
        || [...this.loadedBlocks.keys()].some(locale => this.isBlockLoaded(name, locale))

      if (!alive) this.unownedBlocks.delete(name)
    }
  }
}

export function createFintI18n<Schema extends MessageSchemaConstraint = any>(options: FintI18nOptions): FintI18n<Schema> {
  return new FintI18n<Schema>(options)
}
