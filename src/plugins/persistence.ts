import type { FintI18n, FintI18nPlugin, Locale } from '../core'
import { negotiateLocale, warn } from '../core'
import { tagChain } from '../core/negotiate'
import { PluginSubscriptions } from './subscriptions'

export interface PersistenceOptions {
  key?: string
  storage?: Storage
  syncTabs?: boolean
  /**
   * Локали, которые разрешено восстанавливать из хранилища.
   *
   * Нужна, когда словари задаются через `mergeMessages()`, а не лоадерами:
   * иначе библиотеке неоткуда узнать список существующих локалей, и значение
   * из хранилища применено не будет.
   */
  allowedLocales?: Locale[]
}

function isCanonicalTag(tag: string): boolean {
  try {
    return Intl.getCanonicalLocales(tag)[0] === tag
  }
  catch {
    return false
  }
}

export class PersistencePlugin implements FintI18nPlugin {
  public name = 'persistence'
  private options: PersistenceOptions
  private subscriptions = new PluginSubscriptions()
  private unknownLocalesWarned = false

  constructor(options: PersistenceOptions = {}) {
    this.options = {
      ...options,
      key: options.key ?? 'fint-i18n-locale',
      syncTabs: options.syncTabs ?? true,
    }
  }

  /**
   * Локали, о существовании которых есть подтверждение, либо `null` — если
   * подтверждения нет ни одного. Источники по убыванию надёжности: явный
   * список, реестр лоадеров, уже загруженные словари.
   */
  private knownLocales(i18n: FintI18n): readonly Locale[] | null {
    if (this.options.allowedLocales) return this.options.allowedLocales

    const available = i18n.getAvailableLocales()

    return available.length > 0 ? available : null
  }

  /**
   * Само обращение к `localStorage` бросает, когда хранилище запрещено
   * настройками браузера или страница живёт на opaque origin. Приложение от
   * этого падать не должно — выбор локали просто не переживёт перезагрузку.
   */
  private resolveStorage(): Storage | undefined {
    if (this.options.storage) return this.options.storage

    try {
      return typeof window !== 'undefined' ? window.localStorage : undefined
    }
    catch {
      return undefined
    }
  }

  install(i18n: FintI18n) {
    const storageKey = this.options.key!
    const storage = this.resolveStorage()

    if (!storage || typeof storage.getItem !== 'function') return

    // Значение из storage могло устареть или быть подменено — принимаем только
    // локали, о существовании которых есть подтверждение. Если подтверждения
    // нет, значение не применяется: подменённый ключ иначе оставил бы
    // приложение вообще без переводов.
    //
    // Сопоставление идёт через `negotiateLocale`, а не по точному совпадению:
    // сохранённая `ru-RU` при существующей `ru` — обычное дело, когда локаль
    // пришла из браузера, и отвергать её значило бы терять выбор пользователя.
    // Лоадеры `en` обслуживают и `en-GB`, поэтому регион остаётся при локали: по
    // нему форматируются даты. Явный `allowedLocales` понимается буквально.
    const resolveStored = (value: string | null): Locale | null => {
      if (!value) return null

      const known = this.knownLocales(i18n)

      if (!known) {
        if (!this.unknownLocalesWarned) {
          this.unknownLocalesWarned = true
          warn(
            i18n.hooks,
            'persisted-locale-unknown',
            'PersistencePlugin cannot tell which locales exist; stored locale ignored. Pass `allowedLocales`.',
          )
        }
        return null
      }

      const match = negotiateLocale([value], known)
      const served = !this.options.allowedLocales && match && i18n.getKnownLocales().includes(match)

      return (served && tagChain(value).includes(match) && isCanonicalTag(value) ? value : match) ?? null
    }

    // Load initial locale
    const saved = resolveStored(storage.getItem(storageKey))
    if (saved !== null) void i18n.setLocale(saved)

    // Локаль из другой вкладки там уже записана. Записать её ещё раз значило бы
    // вернуть отправителю событием, а тот к тому времени мог уйти на следующую:
    // вкладки переключали бы друг друга без конца.
    let received: Locale | null = null

    // Save on change
    this.subscriptions.add(i18n, i18n.hooks.on('onLocaleChange', ({ locale }) => {
      const echo = locale === received
      received = null
      if (echo) return

      try {
        storage.setItem(storageKey, locale)
      }
      catch {
        // Квота или приватный режим. Локаль уже переключена, и отклонять из-за
        // этого `setLocale()` нельзя.
      }
    }))

    // Sync tabs
    if (this.options.syncTabs && typeof window !== 'undefined') {
      const onStorage = (event: StorageEvent) => {
        if (event.key !== storageKey) return

        const next = resolveStored(event.newValue)
        if (next === null) return

        received = next
        void i18n.setLocale(next)
      }
      window.addEventListener('storage', onStorage)
      this.subscriptions.add(i18n, () => window.removeEventListener('storage', onStorage))
    }
  }

  uninstall(i18n?: FintI18n) {
    this.subscriptions.release(i18n)
  }
}
