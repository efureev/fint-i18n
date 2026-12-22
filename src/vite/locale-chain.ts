/**
 * Теги, словарь которых обслуживает локаль, от точного к общему: `zh-TW` →
 * `zh-Hant` → `zh`. Повторяет `tagChain` ядра: слой dev-сервера рантайм не
 * импортирует. Расхождение стережёт тест `write-patch.test.ts`.
 */
export function dictionaryChain(locale: string): string[] {
  const chain = locale.split('-').map((_, index, parts) => parts.slice(0, parts.length - index).join('-'))

  if (chain.length > 1) {
    try {
      const { script } = new Intl.Locale(locale).maximize()
      if (script) chain.splice(-1, 0, `${chain[chain.length - 1]}-${script}`)
    }
    catch {
      // Не тег BCP 47 — письменности у него нет.
    }
  }

  return chain
}
