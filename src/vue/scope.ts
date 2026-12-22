import { computed, getCurrentInstance, onScopeDispose, onServerPrefetch, queuePostFlushCb, ref, type ComputedRef, type Ref } from 'vue'
import type { Locale } from '../core'
import { warn } from '../core'
import { isBlockPattern } from '../core/loader-registry'
import { useFintI18n } from './inject'

export interface UseI18nScopeOptions {
  /**
   * Префиксовать ключи именем блока: `t('login')` → `t('auth.login')`.
   * Работает только с одиночным конкретным блоком (не паттерном).
   */
  prefix?: boolean
}

export interface I18nScope {
  t: (key: string, params?: Record<string, any>) => string
  locale: ComputedRef<Locale>
  setLocale: (l: Locale) => Promise<void>
}

export interface I18nScopeSync extends I18nScope {
  /**
   * Становится `true`, когда загрузка блоков завершилась — **в любом исходе**.
   * Отказ хотя бы одного блока не оставляет скоуп в вечной загрузке, признак
   * отказа смотрите в `error`.
   */
  ready: Ref<boolean>
  /** Причина отказа загрузки, иначе `null`. */
  error: Ref<unknown>
}

function setupScope(blocks: string | readonly string[], options: UseI18nScopeOptions) {
  const i18n = useFintI18n()
  const normalizedBlocks = typeof blocks === 'string' ? [blocks] : blocks

  // Не `onUnmounted`: Suspense теряет его у ветки, которую сменили до конца
  // загрузки, а в чужом `effectScope` он достался бы случайному компоненту.
  // Отложено до конца обновления, чтобы блок, нужный и следующей странице, не
  // выгрузился между уходом одной и появлением другой.
  onScopeDispose(() => {
    queuePostFlushCb(() => normalizedBlocks.forEach(block => i18n.unregisterUsage(block)))
  })
  const isLoaded = () => normalizedBlocks.every(block => i18n.isBlockLoaded(block))
  const loaded = isLoaded()

  const loads = normalizedBlocks.map((block) => {
    i18n.registerUsage(block)
    return i18n.loadBlock(block)
  })

  let prefix = ''
  if (options.prefix) {
    if (normalizedBlocks.length === 1 && !isBlockPattern(normalizedBlocks[0])) {
      prefix = `${normalizedBlocks[0]}.`
    }
    else {
      warn(
        i18n.hooks,
        'scope-prefix-ignored',
        '`prefix` option is ignored: it requires a single concrete block name',
        { blocks: normalizedBlocks },
      )
    }
  }

  const scope: I18nScope = {
    t: (key: string, params?: Record<string, any>) => i18n.t(prefix + key, params),
    locale: computed(() => i18n.locale.value),
    setLocale: (l: Locale) => i18n.setLocale(l),
  }

  return { loads, scope, loaded, isLoaded }
}

/**
 * Асинхронный скоуп блоков: дожидается загрузки.
 * Требует `await` в `<script setup>` (т.е. `<Suspense>` выше по дереву).
 */
export async function useI18nScope(blocks: string | readonly string[], options: UseI18nScopeOptions = {}): Promise<I18nScope> {
  const { loads, scope } = setupScope(blocks, options)
  await Promise.all(loads)
  return scope
}

/**
 * Синхронный вариант useI18nScope — не требует Suspense.
 * Блоки загружаются в фоне; `ready` сигнализирует о готовности.
 */
export function useI18nScopeSync(blocks: string | readonly string[], options: UseI18nScopeOptions = {}): I18nScopeSync {
  const { loads, scope, loaded, isLoaded } = setupScope(blocks, options)
  const ready = ref(loaded)
  const error = ref<unknown>(null)

  // `allSettled` не отклоняется, поэтому обработчик отказов не нужен.
  const settled = Promise.allSettled(loads).then((results) => {
    const failed = results.find(result => result.status === 'rejected')

    // Отказ уже ушёл в `onError` из `loadConcreteBlock` — вместе с именем
    // блока и локалью. Второй лог отсюда был бы дублем без новых сведений.
    if (failed) {
      error.value = failed.reason
    }

    ready.value = true
  })

  // Сервер ждёт блоки и здесь: снимок обязан их содержать, а разметка — перевод.
  // Отдаёт он то состояние, с которого начнёт клиент: блок, не попавший в снимок,
  // там ещё грузится, и об отказе на сервере клиент не знает.
  if (getCurrentInstance()) {
    onServerPrefetch(async () => {
      await settled
      ready.value = isLoaded()
      error.value = null
    })
  }

  return { ...scope, ready, error }
}
