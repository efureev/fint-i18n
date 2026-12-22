import { isRef, watch, type Ref } from 'vue'
import type { FintI18n, FintI18nPlugin, Locale } from '../core'
import { tagChain } from '../core/negotiate'
import { PluginSubscriptions } from './subscriptions'

/**
 * Минимальный структурный контракт vue-i18n:
 * composer (locale — Ref) либо legacy-инстанс (locale — строка).
 *
 * `any` здесь не небрежность: локаль у vue-i18n сужена до ключей `messages`, а
 * при `messages: Record<string, any>` сверка его типов с точной сигнатурой
 * упирается в предел глубины, и пример из документации не компилируется.
 */
export interface BridgeI18nTarget {
  locale: Ref<any> | Locale
  t: (key: string, params?: Record<string, any>) => string
  /**
   * `(key, locale) => boolean`. Без него перевод на текущем языке не отличить от
   * запасного — тогда верим `t()`.
   */
  te?: any
}

export interface BridgeOptions {
  /** vue-i18n composer / legacy-инстанс; объекты с `.global` разворачиваются автоматически. */
  i18n: BridgeI18nTarget | { global: BridgeI18nTarget }
  /**
   * Кто отвечает, если перевод есть у обоих: `'fint'` (по умолчанию) или
   * `'vue-i18n'`. Приоритет действует среди равных: запасной перевод одного
   * всегда уступает переводу другого на текущем языке.
   */
  priority?: 'fint' | 'vue-i18n'
}

export class BridgePlugin implements FintI18nPlugin {
  public name = 'bridge'
  private options: BridgeOptions
  private subscriptions = new PluginSubscriptions()

  constructor(options: BridgeOptions) {
    this.options = options
  }

  install(fintI18n: FintI18n) {
    const raw = this.options.i18n
    const target: BridgeI18nTarget = 'global' in raw ? raw.global : raw
    const priority = this.options.priority ?? 'fint'

    // Sync locale: vue-i18n -> fint-i18n.
    // Composer: locale — Ref; legacy: строковое свойство (реактивно, если сам
    // инстанс reactive — тогда watch по геттеру отслеживает изменения).
    const readLocale = isRef(target.locale)
      ? () => (target.locale as Ref<Locale>).value
      : () => target.locale as Locale

    // Собственная запись в vue-i18n возвращается сюда же эхом. Отличать её
    // сравнением локалей нельзя: возврат к текущей локали — тоже запрос, он
    // отменяет переход, который ещё грузит блоки. Поэтому флаг, а синхронный
    // `flush` нужен, чтобы эхо приходило внутри самой записи.
    let echo = false

    const stopLocaleWatch = watch(
      readLocale,
      (newLocale) => {
        if (!echo) void fintI18n.setLocale(newLocale)
      },
      { immediate: true, flush: 'sync' },
    )

    // `t()` у vue-i18n молча отдаёт и перевод из своей запасной локали.
    const speaksCurrent = (key: string) =>
      !target.te || tagChain(fintI18n.locale.value).some(tag => target.te(key, tag))

    this.subscriptions.add(
      fintI18n,
      stopLocaleWatch,
      // Sync locale: fint-i18n -> vue-i18n
      fintI18n.hooks.on('onLocaleChange', ({ locale }) => {
        echo = true
        try {
          if (isRef(target.locale)) target.locale.value = locale
          else target.locale = locale
        }
        finally {
          echo = false
        }
      }),
      // Proxy translations
      fintI18n.hooks.on('onTranslate', (data) => {
        const found = data.result !== undefined
        const isCurrent = found && data.fallbackLocale === undefined
        if (isCurrent && priority === 'fint') return data

        const better = found && speaksCurrent(data.key)
        if (found && !better && (isCurrent || priority === 'fint')) return data

        const translated = data.params ? target.t(data.key, data.params) : target.t(data.key)
        if (translated === data.key) return data

        return { ...data, result: translated, fallbackLocale: better ? undefined : data.fallbackLocale }
      }),
    )
  }

  uninstall(fintI18n?: FintI18n) {
    this.subscriptions.release(fintI18n)
  }
}
