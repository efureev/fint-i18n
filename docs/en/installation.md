# Installation and Getting Started

`@feugene/fint-i18n` is a lightweight and performant localization solution for Vue 3 applications, developed with a focus on speed and minimal bundle size.

## Installation

Install the package using your dependency manager:

```bash
# yarn
yarn add @feugene/fint-i18n

# npm
npm install @feugene/fint-i18n

# pnpm
pnpm add @feugene/fint-i18n
```

## Basic Configuration

To get started, you need to create an i18n instance and register it as a plugin in your Vue application.

### 1. Preparing the File Structure

Recommended file structure for storing translations:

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
      en.ts        # English locale loaders
      ru.ts        # Russian locale loaders
      index.ts     # Per-locale re-exports (see below)
  main.ts          # Application initialization
```

> [!TIP]
> Each locale lives in its own module. This lets the application and any
> donor packages import only the languages they actually need, while the
> bundler tree-shakes the rest. See
> [Authoring localization packages](./authoring-localization-packages.md).

### 2. Per-locale loader exports (`i18n/messages/*`)

Loaders allow the library to load translations asynchronously, splitting
them into chunks. Each language is declared in its own file — this is the
recommended layout both for applications and for donor packages.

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
> If you need a fat aggregate of every locale (for demos, e2e tests,
> tooling), put it in a separate `src/i18n/messages/all.ts` and import it
> explicitly (`./i18n/messages/all`). **Do not re-export `all` from
> `index.ts`** — otherwise any `import { en } from './i18n/messages'`
> would pull every language into the graph and break tree-shaking. The
> matching `package.json#exports` setup for donor packages is described
> in [Authoring localization packages](./authoring-localization-packages.md#optional-allts).

### 3. Initialization in `main.ts`

```typescript
// src/main.ts
import { createApp } from 'vue'
import App from './App.vue'
import { createFintI18n } from '@feugene/fint-i18n/core'
import { installI18n } from '@feugene/fint-i18n/vue'
// Import only the locales the application actually ships.
import { en as appEn, ru as appRu } from './i18n/messages'
import { GRANULARITY_I18N_BLOCK, en as granularityEn, ru as granularityRu } from '@feugene/granularity/i18n'

const i18n = createFintI18n({
  locale: 'en',           // Initial language
  fallbackLocale: 'en',   // Fallback language
  // Locales not listed here are tree-shaken out of the production bundle.
  loaders: [appEn, appRu, granularityEn, granularityRu],
})

// granularity components read `gr.*` through `t()` and never call
// `useI18nScope`, so nobody else asks for their block.
i18n.registerBlocks([GRANULARITY_I18N_BLOCK])
await i18n.loadUsedBlocks(i18n.locale.value)

const app = createApp(App)
installI18n(app, i18n)
app.mount('#app')
```

A loader alone loads nothing: a block is fetched when someone registers it —
a component through `useI18nScope`, or the application through
`registerBlocks()`. A package that reads its keys through `t()` without a scope
leaves that to the application; skip it and the package's components quietly
stay on their built-in strings. Registered blocks for a new language are loaded
by `setLocale()` before it switches — see [Blocks](./blocks.md).

`setLocale()` is also what switches the language. `GrConfigProvider` from
`@feugene/granularity` 1.1.0 calls it for you when its `locale` prop changes.

> [!TIP]
> If you have only one locale and one package with translations, `loaders`
> can still be passed as a single `LocaleLoaderCollection` without an array.

## Merge and Resolve Rules

- `loaders: [packageA, packageB]` are merged **from left to right**.
- If the same `block` is declared in multiple packages, its loaders are combined into an array in the same order.
- If a `block` already has an array of loaders, it is flattened into the general list.
- All loaders for a found block are executed **sequentially**.
- In case of key conflicts in messages, the last loaded value overrides the previous one.
- When `loadBlock('pages.articles')` is called, it first looks for an exact block match, then the nearest parent block (`pages`).
- A regional locale falls back to its base language: with `locale: 'ru-RU'` and loaders registered for `ru`, the `ru` dictionary is used and stored under `ru-RU`. See [Blocks](./blocks.md#regional-subtags).

## Locale Tags

A locale is a plain object key, but it is also handed to `Intl` as-is — plural
rules, `n()` and `d()` all build on it. **Use BCP 47 tags** (`en`, `ru`,
`en-GB`, `pt-BR`): an invalid tag does not break translation, but it does fall
back to English rules with a warning, and that is easy to miss.

Keeping the region in the tag is what makes `en-GB` format dates the British way
while still reading the `en` dictionary — so prefer `en-GB` over inventing
`en_gb` or `british`.

To choose the starting tag from what the user actually prefers, use
[`negotiateLocale()`](./api.md#locale-negotiation) rather than matching by hand.

## TypeScript

The package is written entirely in TypeScript and provides excellent DX out of the box. If you use `Volar` (or the `Vue - Official` extension), you will get type support in templates for global properties such as `$t`.

> [!TIP]
> For maximum performance, the library uses JIT compilation. A string template is turned into a JS function the first time its key is used and is served from a cache afterwards; loading a large block compiles nothing.

### Migration: global type augmentation is now opt-in

Runtime registration of `$t`, `$i18n`, and the `v-t` directive is done by
`installI18n()` (with `globalInstall` enabled). However, the **TypeScript
template typings** for these are no longer applied automatically — you must
opt in by importing the augmentation module once (e.g. in your app entry or
any `*.d.ts` picked up by your `tsconfig`):

```typescript
import '@feugene/fint-i18n/vue/global-types'
```

This declares `ComponentCustomProperties.$t` / `$i18n` and the `v-t` directive
types so templates type-check under Volar / `vue-tsc`.

> [!IMPORTANT]
> Previously this augmentation was applied for you as a side effect of importing
> the library. If you relied on template typings for `$t`/`$i18n`/`v-t`, add the
> import above after upgrading — the runtime behavior is unchanged. This keeps
> the global scope clean for consumers that use only composables or the
> directive.
