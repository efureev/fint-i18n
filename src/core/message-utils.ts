import type { MessageSchema, MessageValue } from './types'

/** Не `Object.hasOwn`: его нет в Safari до 15.4, а сборщики его не полифилят. */
export function hasOwn(target: object, key: string): boolean {
  // eslint-disable-next-line e18e/prefer-object-has-own
  return Object.prototype.hasOwnProperty.call(target, key)
}

export function isMessageObject(value: unknown): value is MessageSchema {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

/**
 * Вложенная ветка словаря; нет её или на её месте лист — заводится пустая.
 *
 * Проверка собственного ключа обязательна: словарь приходит извне, и ключ
 * `__proto__` из `JSON.parse` иначе привёл бы слияние в `Object.prototype`.
 */
export function ensureBranch(target: any, key: string): any {
  if (!hasOwn(target, key) || !isMessageObject(target[key])) target[key] = {}

  // Именно повторное чтение: у реактивного стора оно отдаёт прокси, а
  // результат присваивания — сырой объект, запись в который никого не разбудит.
  return target[key]
}

export function deepMerge(target: any, source: any): void {
  for (const key in source) {
    if (isMessageObject(source[key])) deepMerge(ensureBranch(target, key), source[key])
    else target[key] = source[key]
  }
}

export function mergeMessageValues(target: MessageValue, source: MessageValue): MessageValue {
  if (isMessageObject(target) && isMessageObject(source)) {
    const merged = {}
    deepMerge(merged, target)
    deepMerge(merged, source)
    return merged
  }

  return source
}

export function getMessageValue(messages: Record<string, any>, key: string): unknown {
  let current: unknown = messages
  let segmentStart = 0

  while (current && typeof current === 'object') {
    const separatorIndex = key.indexOf('.', segmentStart)
    const segment = separatorIndex === -1
      ? key.slice(segmentStart)
      : key.slice(segmentStart, separatorIndex)

    const next = (current as Record<string, unknown>)[segment]

    // Унаследованные `constructor` и `__proto__` — не сообщения. Чтение идёт
    // раньше проверки: реактивный стор подписывает эффект только на него.
    if (next === undefined || !hasOwn(current, segment)) return undefined
    if (separatorIndex === -1) return next

    current = next

    segmentStart = separatorIndex + 1
  }

  return undefined
}
