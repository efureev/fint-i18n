# Defining Messages and Translation Methods

The `@feugene/fint-i18n` library offers flexible ways to define messages: from static JSON files to dynamic merging of objects at runtime.

## Message Format

Messages are standard JS objects (or JSON files). Unlimited nesting is supported.

```json5
// common.json
{
  "welcome": "Welcome, {name}!",
  "actions": {
    "save": "Save",
    "cancel": "Cancel"
  }
}
```

### Parameters (Placeholders)

You can use named parameters in curly braces `{param}`.
When calling `t()`, these parameters will be replaced by their corresponding values.

```json
{
  "notifications": "You have {count} new messages"
}
```

### Plural Forms

Plural forms are an object whose keys are all form keys — CLDR categories
(`zero`, `one`, `two`, `few`, `many`, `other`) or exact values (`=0`, `=-1`).
`other` is required.

```json
{
  "files": {
    "=0": "no files",
    "one": "{n} file",
    "other": "{n} files"
  },
  "filesRu": {
    "one": "{n} файл",
    "few": "{n} файла",
    "many": "{n} файлов",
    "other": "{n} файла"
  }
}
```

The form is chosen by the `count` (or `n`) parameter: `t('files', { n: 5 })`.

Because plurals are the shape of the value, no character inside a message string
is special: `"Name | Email"` is plain text and is always rendered whole. An
object is only treated as forms when **every** key is a form key, so an ordinary
namespace is never mistaken for one. Full reference: [api.md](./api.md#pluralization).

## Methods for Defining Translations

### 1. Static Loaders (Lazy Loading)

This is the recommended method for most applications. Translations are loaded on demand, splitting your application into chunks.

```typescript
// messages/en.ts
import type { LocaleLoaderCollection } from '@feugene/fint-i18n/core'

export const en: LocaleLoaderCollection = {
  en: {
    common: () => import('../locales/en/common.json'),
    admin: () => import('../locales/en/admin.json'),
  },
}

export default en
```

```typescript
// messages/ru.ts
import type { LocaleLoaderCollection } from '@feugene/fint-i18n/core'

export const ru: LocaleLoaderCollection = {
  ru: {
    common: () => import('../locales/ru/common.json'),
    admin: () => import('../locales/ru/admin.json'),
  },
}

export default ru
```

```typescript
// messages/index.ts
export { en } from './en'
export { ru } from './ru'
```

Each locale lives in its own module and is exported by name — this lets the
application import only the languages it needs while the bundler tree-shakes
the rest. See [Authoring localization
packages](./authoring-localization-packages.md) for the full guideline.

### 2. Composition of Loaders from Multiple Packages

```typescript
import { createFintI18n } from '@feugene/fint-i18n/core'
import { en as appEn, ru as appRu } from './messages'
import { GRANULARITY_I18N_BLOCK, en as granularityEn, ru as granularityRu } from '@feugene/granularity/i18n'

const i18n = createFintI18n({
  locale: 'en',
  fallbackLocale: 'en',
  // Only the locales the application actually ships are bundled.
  loaders: [appEn, appRu, granularityEn, granularityRu],
})

// The package reads its block through `t()`, so the application registers it.
i18n.registerBlocks([GRANULARITY_I18N_BLOCK])
await i18n.loadUsedBlocks(i18n.locale.value)
```

If multiple collections declare the same block, their loaders will be
executed sequentially in the order of the `loaders: [...]` array. Declaring a
loader does not load its block — see
[Installation](./installation.md#3-initialization-in-maints).

### 3. Multiple Loaders for a Single Block

```typescript
export const en: LocaleLoaderCollection = {
  en: {
    common: [
      () => import('../locales/en/common.base.json'),
      () => import('../locales/en/common.override.json'),
    ],
  },
}
```

This is useful when a single block needs to be assembled from multiple sources within one package.

### 4. Dynamic Merging (mergeMessages)

If you need to add translations dynamically (e.g., received via an API or from a third-party plugin), use the `mergeMessages` method.

```typescript
const { mergeMessages, locale } = useFintI18n()

// mergeMessages(locale, blockName, messages) — the locale is explicit,
// the method has no notion of a "current" one.
mergeMessages(locale.value, 'custom', {
  dynamic_key: 'Dynamic value'
})

// Plural forms merge the same way — they are just a value shape.
mergeMessages(locale.value, 'cart', {
  items: { one: '{n} item', other: '{n} items' }
})
```

> [!NOTE]
> `mergeMessages` only merges. A message is compiled into a function the first time
> it is actually requested, and the result is cached — a large block does not pay
> for strings nobody renders.

## Deep Structures and Partial Loading

The library supports a hierarchical structure of blocks. You can load an entire block or just parts of it.

Example loader structure:
```typescript
const loaders = {
  en: {
    pages: () => import('./locales/en/pages.json'),
    'pages.articles': () => import('./locales/en/pages/articles.json'),
  }
}
```

If you call `loadBlock('pages.articles')`, only the specified JSON will be loaded. If `pages.json` already contained some data, they will be merged.

### Merge and Resolve Rules

- First, it looks for an exact `blockName`.
- If an exact block is not found, the library looks for the nearest parent block (`pages.articles.comments` → `pages.articles` → `pages`).
- If neither is found and the locale carries subtags, they are dropped one at a time (`zh-Hant-TW` → `zh-Hant` → `zh`, and `zh-TW` takes the same path).
- All found loaders for the block are executed sequentially.
- When merging messages, the last value for a key wins.
- For top-level `loaders: [packageA, packageB, packageC]`, the override order matches the array order.

## Compilation Features

A message is passed through a **JIT compiler** the first time it is requested, which
turns the string `"Hello, {name}!"` into a function:
`params => "Hello, " + params.name + "!"`. The function is cached per locale and key.

This ensures:
- **Instant Resolution**: No time is spent parsing strings or RegExps on subsequent `t()` calls.
- **Nothing wasted**: Loading a block costs a merge, not a compilation of every string in it.
