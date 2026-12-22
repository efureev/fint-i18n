import type { FintI18n } from '../core'

/**
 * Подписки плагина по инстансам: один объект плагина можно отдать нескольким, и
 * `dispose()` одного не должен отключать остальные.
 */
export class PluginSubscriptions {
  private byInstance = new Map<FintI18n, (() => void)[]>()

  add(instance: FintI18n, ...offs: (() => void)[]): void {
    this.byInstance.set(instance, [...this.byInstance.get(instance) ?? [], ...offs])
  }

  /** Без аргумента снимает подписки со всех инстансов. */
  release(instance?: FintI18n): void {
    for (const [owner, offs] of this.byInstance) {
      if (instance && owner !== instance) continue

      offs.forEach(off => off())
      this.byInstance.delete(owner)
    }
  }
}
