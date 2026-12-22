import type { FintI18n, FintI18nHooks, FintI18nPlugin } from '../core'
import { PluginSubscriptions } from './subscriptions'

type LoggerFn = (message?: any, ...optionalParams: any[]) => void
type HookName = keyof FintI18nHooks
type HookPayload<K extends HookName> = Parameters<FintI18nHooks[K]>[0]

export interface HookLoggerPluginOptions {
  logger?: LoggerFn
  prefix?: string
}

const hookNames: HookName[] = [
  'afterInit',
  'onLocaleChange',
  'beforeLoadBlock',
  'afterLoadBlock',
  'onMissingKey',
  'onTranslate',
  'onFallback',
  'onRetry',
  'onError',
  'onWarning'
]

export class HookLoggerPlugin implements FintI18nPlugin {
  public name = 'hook-logger'
  private options: Required<HookLoggerPluginOptions>
  private subscriptions = new PluginSubscriptions()

  constructor(options: HookLoggerPluginOptions = {}) {
    this.options = {
      logger: options.logger ?? console.log,
      prefix: options.prefix ?? '[fint-i18n] Hook',
    }
  }

  install(i18n: FintI18n) {
    hookNames.forEach(hookName => this.registerHook(i18n, hookName))
  }

  uninstall(i18n?: FintI18n) {
    this.subscriptions.release(i18n)
  }

  private registerHook<K extends HookName>(i18n: FintI18n, hookName: K) {
    const logHook = (payload: HookPayload<K>) => {
      this.options.logger(`${this.options.prefix} "${hookName}" called`, payload)
      return payload
    }
    this.subscriptions.add(i18n, i18n.hooks.on(hookName, logHook as FintI18nHooks[K]))
  }
}
