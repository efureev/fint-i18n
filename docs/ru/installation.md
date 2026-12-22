# Установка и начало работы

`@feugene/fint-i18n` — это легковесное и производительное решение для локализации приложений на Vue 3, разработанное с упором на скорость работы и минимальный размер бандла.

## Установка

Установите пакет с помощью вашего менеджера зависимостей:

```bash
# yarn
yarn add @feugene/fint-i18n

# npm
npm install @feugene/fint-i18n

# pnpm
pnpm add @feugene/fint-i18n
```

## Базовая конфигурация

Для начала работы необходимо создать экземпляр i18n и зарегистрировать его как плагин в приложении Vue.

### 1. Подготовка структуры файлов

Рекомендуемая структура файлов для хранения переводов:

```text
src/
  i18n/
    locales/
      en/
        common.json
        auth.json
      ru/
        common.json
        auth.json
    messages/
      en.ts        # Лоадеры английской локали
      ru.ts        # Лоадеры русской локали
      index.ts     # Реэкспорт per-locale (см. ниже)
  main.ts          # Инициализация приложения
```

> [!TIP]
> Каждая локаль выносится в отдельный модуль. Это позволяет приложению
> и пакетам-донорам импортировать только нужные языки, а сборщик удалит
> остальные при tree-shaking. Подробнее см.
> [Authoring localization packages](./authoring-localization-packages.md).

### 2. Экспорт per-locale лоадеров (`i18n/messages/*`)

Лоадеры позволяют библиотеке загружать переводы асинхронно, разделяя их
на чанки. Каждый язык объявляется в отдельном файле — это и есть
рекомендуемый формат для приложений и для пакетов-доноров.

```typescript
// src/i18n/messages/en.ts
import type { LocaleLoaderCollection } from '@feugene/fint-i18n/core'

export const en: LocaleLoaderCollection = {
  en: {
    common: () => import('../locales/en/common.json'),
    auth: () => import('../locales/en/auth.json'),
  },
}

export default en
```

```typescript
// src/i18n/messages/ru.ts
import type { LocaleLoaderCollection } from '@feugene/fint-i18n/core'

export const ru: LocaleLoaderCollection = {
  ru: {
    common: () => import('../locales/ru/common.json'),
    auth: () => import('../locales/ru/auth.json'),
  },
}

export default ru
```

```typescript
// src/i18n/messages/index.ts
export { en } from './en'
export { ru } from './ru'
```

> [!TIP]
> Если нужен «жирный» агрегат всех локалей (для демо, e2e, инструментов),
> заведите отдельный `src/i18n/messages/all.ts` и импортируйте его явно
> (`./i18n/messages/all`). **Не реэкспортируйте `all` из `index.ts`** —
> иначе любой `import { en } from './i18n/messages'` потянет в граф все
> языки и tree-shaking сломается. Подробности и пример настройки
> `package.json#exports` для пакетов-доноров — в
> [Authoring localization packages](./authoring-localization-packages.md#опциональный-allts).

### 3. Инициализация в `main.ts`

```typescript
// src/main.ts
import { createApp } from 'vue'
import App from './App.vue'
import { createFintI18n } from '@feugene/fint-i18n/core'
import { installI18n } from '@feugene/fint-i18n/vue'

// Импортируем только те локали, которые реально нужны приложению.
import { en as appEn, ru as appRu } from './i18n/messages'
import { GRANULARITY_I18N_BLOCK, en as granularityEn, ru as granularityRu } from '@feugene/granularity/i18n'

const i18n = createFintI18n({
  locale: 'ru',           // Начальный язык
  fallbackLocale: 'en',   // Резервный язык
  // Все локали, не перечисленные здесь, будут удалены сборщиком.
  loaders: [appEn, appRu, granularityEn, granularityRu],
})

// Компоненты granularity читают `gr.*` через `t()` и `useI18nScope` не зовут —
// кроме приложения, их блок никто не попросит.
i18n.registerBlocks([GRANULARITY_I18N_BLOCK])
await i18n.loadUsedBlocks(i18n.locale.value)

const app = createApp(App)
installI18n(app, i18n)
app.mount('#app')
```

Лоадер сам по себе ничего не грузит: блок загружается, когда его кто-то
зарегистрировал, — компонент через `useI18nScope` или приложение через
`registerBlocks()`. Пакет, который читает свои ключи через `t()` без скоупа,
оставляет это приложению; пропустите шаг — и компоненты пакета молча останутся
на встроенных строках. Зарегистрированные блоки для нового языка `setLocale()`
догружает до переключения — см. [Блоки](./blocks.md).

Язык переключает тот же `setLocale()`. `GrConfigProvider` из
`@feugene/granularity` 1.1.0 зовёт его сам при смене пропа `locale`.

> [!TIP]
> Если у вас только одна локаль и один пакет с переводами, `loaders`
> по-прежнему можно передать одной `LocaleLoaderCollection` без массива.

## Правила merge и resolve

- `loaders: [packageA, packageB]` мерджится **слева направо**.
- Если один и тот же `block` объявлен в нескольких пакетах, его loaders объединяются в массив в том же порядке.
- Если у одного `block` уже указан массив loaders, он flatten-ится в общий список.
- Все loaders найденного блока выполняются **последовательно**.
- При совпадении ключей в сообщениях последнее загруженное значение переопределяет предыдущее.
- При `loadBlock('pages.articles')` сначала ищется точный block, затем ближайший parent block (`pages`).
- Региональная локаль откатывается на базовый язык: при `locale: 'ru-RU'` и лоадерах, зарегистрированных под `ru`, используется словарь `ru`, а кладётся он под `ru-RU`. См. [Блоки](./blocks.md#региональные-подтеги).

## Теги локалей

Локаль — обычный ключ объекта, но она же уходит в `Intl` как есть: на ней
построены правила плюрализации, `n()` и `d()`. **Используйте теги BCP 47**
(`en`, `ru`, `en-GB`, `pt-BR`): невалидный тег перевод не сломает, но откатит
правила на английские с предупреждением, а это легко пропустить.

Именно регион в теге позволяет `en-GB` форматировать даты по-британски, читая
при этом словарь `en`, — поэтому `en-GB` лучше самодельных `en_gb` или
`british`.

Чтобы выбрать стартовый тег из того, что действительно предпочитает
пользователь, используйте [`negotiateLocale()`](./api.md#подбор-локали), а не
ручное сопоставление.

## TypeScript

Пакет полностью написан на TypeScript и предоставляет отличный DX "из коробки". Если вы используете `Volar` (или расширение `Vue - Official`), вы получите поддержку типов в шаблонах для глобальных свойств, таких как `$t`.

> [!TIP]
> Для максимальной производительности библиотека использует JIT-компиляцию. Шаблон строки превращается в JS-функцию при первом обращении к ключу и дальше отдаётся из кэша; загрузка большого блока сама по себе ничего не компилирует.

### Migration: глобальная аугментация типов теперь opt-in

Рантайм-регистрацию `$t`, `$i18n` и директивы `v-t` выполняет `installI18n()`
(при включённом `globalInstall`). Однако **TypeScript-типизация в шаблонах** для
них больше не подключается автоматически — её нужно включить явно, один раз
импортировав модуль аугментации (например, в entry-файле приложения или в любом
`*.d.ts`, который видит ваш `tsconfig`):

```typescript
import '@feugene/fint-i18n/vue/global-types'
```

Это объявляет `ComponentCustomProperties.$t` / `$i18n` и типы директивы `v-t`,
чтобы шаблоны проходили проверку типов под Volar / `vue-tsc`.

> [!IMPORTANT]
> Раньше эта аугментация подключалась за вас как побочный эффект импорта
> библиотеки. Если вы полагались на типизацию `$t`/`$i18n`/`v-t` в шаблонах,
> добавьте импорт выше после обновления — поведение в рантайме не изменилось.
> Это оставляет глобальную область чистой для потребителей, использующих только
> композаблы или директиву.
