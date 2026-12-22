import { describe, it, expect, vi } from 'vitest'
import { HookManager } from '../hooks'
import { createFintI18n } from '../instance'

describe('HookManager', () => {
  it('should register and emit sync hooks', () => {
    const manager = new HookManager()
    const handler = vi.fn().mockImplementation((payload) => ({ ...payload, result: `${payload.result  } modified` }))

    manager.on('onTranslate', handler)
    const result = manager.emitSync('onTranslate', { key: 'test', result: 'Original' })

    expect(handler).toHaveBeenCalled()
    expect(result.result).toBe('Original modified')
  })

  it('should register and emit async hooks', async () => {
    const manager = new HookManager()
    const handler = vi.fn().mockImplementation(async (payload) => {
      return new Promise((resolve) => {
        setTimeout(resolve, 10, { ...payload, block: `${payload.block}_async` })
      })
    })

    manager.on('beforeLoadBlock', handler)
    const result = await manager.emit('beforeLoadBlock', { block: 'auth', locale: 'en' })

    expect(handler).toHaveBeenCalledWith({ block: 'auth', locale: 'en' })
    expect(result).toEqual({ block: 'auth_async', locale: 'en' })
  })

  it('should chain hooks and pass payloads', () => {
    const manager = new HookManager()
    manager.on('onTranslate', (p) => ({ ...p, result: `${p.result  }1` }))
    manager.on('onTranslate', (p) => ({ ...p, result: `${p.result  }2` }))

    const result = manager.emitSync('onTranslate', { key: 'test', result: '0' })
    expect(result.result).toBe('012')
  })

  it('should handle errors in async hooks without crashing (if handled externally)', async () => {
    const manager = new HookManager()
    manager.on('onMissingKey', async () => {
      throw new Error('Hook error')
    })

    await expect(manager.emit('onMissingKey', { key: 'test', locale: 'en' })).rejects.toThrow('Hook error')
  })

  it('should warn when async handler is used in sync hook', () => {
    const manager = new HookManager()
    const consoleSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    
    manager.on('onTranslate', async (p) => p)
    manager.emitSync('onTranslate', { key: 'test', result: '' })

    expect(consoleSpy).toHaveBeenCalledWith(expect.stringContaining('received a promise from handler'))
    consoleSpy.mockRestore()
  })

  it('should unregister hooks via off and returned function', () => {
    const manager = new HookManager()
    const handler = vi.fn()

    const off = manager.on('onLocaleChange', handler)
    manager.emitSync('onLocaleChange', { locale: 'en', previous: 'ru' })
    expect(handler).toHaveBeenCalledTimes(1)

    off()
    manager.emitSync('onLocaleChange', { locale: 'ru', previous: 'en' })
    expect(handler).toHaveBeenCalledTimes(1) // Still 1

    manager.on('onLocaleChange', handler)
    manager.emitSync('onLocaleChange', { locale: 'en', previous: 'ru' })
    expect(handler).toHaveBeenCalledTimes(2)

    manager.off('onLocaleChange', handler)
    manager.emitSync('onLocaleChange', { locale: 'ru', previous: 'en' })
    expect(handler).toHaveBeenCalledTimes(2) // Still 2
  })

  it('should use a stable handler snapshot during sync emit', () => {
    const manager = new HookManager()
    const lateHandler = vi.fn(payload => ({ ...payload, result: `${payload.result}3` }))

    manager.on('onTranslate', payload => {
      manager.on('onTranslate', lateHandler)
      return { ...payload, result: `${payload.result}1` }
    })

    manager.on('onTranslate', payload => ({ ...payload, result: `${payload.result}2` }))

    const firstResult = manager.emitSync('onTranslate', { key: 'test', result: '' })
    expect(firstResult.result).toBe('12')
    expect(lateHandler).not.toHaveBeenCalled()

    const secondResult = manager.emitSync('onTranslate', { key: 'test', result: '' })
    expect(secondResult.result).toBe('123')
    expect(lateHandler).toHaveBeenCalledTimes(1)
  })

  // Одному подписчику `emitSync` не копирует массив — снимок длины даёт тот же
  // результат дешевле. Оба теста ниже держат эту эквивалентность.
  it('keeps the snapshot stable when the only handler subscribes another one', () => {
    const manager = new HookManager()
    const lateHandler = vi.fn(payload => ({ ...payload, result: `${payload.result}late` }))

    manager.on('onTranslate', (payload) => {
      manager.on('onTranslate', lateHandler)
      return { ...payload, result: `${payload.result}first` }
    })

    const result = manager.emitSync('onTranslate', { key: 'test', result: '' })

    expect(result.result).toBe('first')
    expect(lateHandler).not.toHaveBeenCalled()

    expect(manager.emitSync('onTranslate', { key: 'test', result: '' }).result).toBe('firstlate')
  })

  it('survives the only handler unsubscribing itself mid-emit', () => {
    const manager = new HookManager()
    const handler = vi.fn(payload => ({ ...payload, result: 'once' }))

    const off = manager.on('onTranslate', (payload) => {
      off()
      return handler(payload)
    })

    expect(manager.emitSync('onTranslate', { key: 'test', result: '' }).result).toBe('once')
    expect(handler).toHaveBeenCalledTimes(1)

    // Подписки не осталось — второй эмит проходит мимо.
    expect(manager.emitSync('onTranslate', { key: 'test', result: 'raw' }).result).toBe('raw')
    expect(handler).toHaveBeenCalledTimes(1)
    expect(manager.has('onTranslate')).toBe(false)
  })
})

describe('a subscriber that fails', () => {
  const silent = () => vi.spyOn(console, 'error').mockImplementation(() => {})

  it('does not stop the ones after it, and does not reach the caller', () => {
    const errorLog = silent()
    const manager = new HookManager()
    manager.on('onTranslate', p => ({ ...p, result: `${p.result}1` }))
    manager.on('onTranslate', () => { throw new Error('plugin') })
    manager.on('onTranslate', p => ({ ...p, result: `${p.result}2` }))

    expect(manager.emitSync('onTranslate', { key: 'k', result: '0' }).result).toBe('012')
    expect(errorLog).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('onTranslate'), expect.any(Error))
    errorLog.mockRestore()
  })

  it('setLocale() resolves: the locale has already changed', async () => {
    const errorLog = silent()
    const i18n = createFintI18n({ locale: 'en' })
    const next = vi.fn()
    i18n.hooks.on('onLocaleChange', () => { throw new Error('analytics') })
    i18n.hooks.on('onLocaleChange', next)

    await i18n.setLocale('ru')

    expect(i18n.locale.value).toBe('ru')
    expect(next).toHaveBeenCalledTimes(1)
    errorLog.mockRestore()
  })

  it('retries go on', async () => {
    const errorLog = silent()
    const loader = vi.fn(async () => ({ k: 'v' })).mockRejectedValueOnce(new Error('network'))
    const i18n = createFintI18n({ locale: 'en', retry: { backoff: () => 0 }, loaders: { en: { a: loader } } })
    i18n.hooks.on('onRetry', () => { throw new Error('logger') })

    await i18n.loadBlock('a')

    expect(i18n.t('a.k')).toBe('v')
    errorLog.mockRestore()
  })

  it('the block stays loaded: for those waiting, for later subscribers, for onError', async () => {
    const errorLog = silent()
    const i18n = createFintI18n({ locale: 'en', loaders: { en: { a: async () => ({ k: 'v' }) } } })
    const onError = vi.fn()
    const next = vi.fn()
    i18n.hooks.on('onError', onError)
    i18n.hooks.on('afterLoadBlock', () => { throw new Error('analytics') })
    i18n.hooks.on('afterLoadBlock', next)

    await i18n.loadBlock('a')

    expect(i18n.t('a.k')).toBe('v')
    expect(next).toHaveBeenCalledTimes(1)
    expect(onError).not.toHaveBeenCalled()
    expect(errorLog).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('afterLoadBlock'), new Error('analytics'))
    errorLog.mockRestore()
  })

  it('beforeLoadBlock can still veto the load', async () => {
    const loader = vi.fn(async () => ({ k: 'v' }))
    const i18n = createFintI18n({ locale: 'en', loaders: { en: { a: loader } } })
    i18n.hooks.on('onError', () => {})
    i18n.hooks.on('beforeLoadBlock', () => { throw new Error('forbidden') })

    await expect(i18n.loadBlock('a')).rejects.toThrow('forbidden')
    expect(loader).not.toHaveBeenCalled()
  })
})

describe('unsubscribing twice', () => {
  it('does not take away another subscription of the same function', () => {
    const manager = new HookManager()
    const shared = vi.fn()
    const off = manager.on('onLocaleChange', shared)
    manager.on('onLocaleChange', shared)

    off()
    off()
    manager.emitSync('onLocaleChange', { locale: 'en', previous: 'ru' })

    expect(shared).toHaveBeenCalledTimes(1)
  })
})

describe('async-подписчик синхронного хука', () => {
  it('его отказ уходит в консоль, а не в unhandledRejection', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const unhandled = vi.fn()
    process.on('unhandledRejection', unhandled)
    const failure = new Error('subscriber')
    const i18n = createFintI18n({ locale: 'en' })
    i18n.hooks.on('onLocaleChange', async () => { throw failure })

    await i18n.setLocale('ru')
    await new Promise(resolve => setTimeout(resolve))

    expect(unhandled).not.toHaveBeenCalled()
    expect(error).toHaveBeenCalledWith('[fint-i18n] Error in onLocaleChange hook:', failure)
    process.off('unhandledRejection', unhandled)
    warn.mockRestore()
    error.mockRestore()
  })
})
