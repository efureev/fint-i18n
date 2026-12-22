# API Reference

This section provides a detailed technical description of all functions, methods, and interfaces of the `@feugene/fint-i18n` library.

---

## Global Functions

### `createFintI18n(options)`

The main function for initializing the library. Imported from `@feugene/fint-i18n/core`.

```typescript
function createFintI18n<Schema extends MessageSchemaConstraint = any>(
  options: FintI18nOptions,
): FintI18n<Schema>;

type Locale = string;
type LocaleBlockLoader = () => Promise<{ default: MessageValue } | MessageValue>;
type LocaleBlockLoaders = LocaleBlockLoader | LocaleBlockLoader[];
type LocaleLoaderCollection = Record<Locale, Record<string, LocaleBlockLoaders>>;
type LocaleLoaderSource = LocaleLoaderCollection | LocaleLoaderCollection[];

interface FintI18nOptions {
  locale: Locale;                    // Initial language
  fallbackLocale?: Locale;           // Fallback language (see default below)
  loaders?: LocaleLoaderSource;      // One or more loader collections
  plugins?: FintI18nPlugin[];        // List of plugins
  preloadFallback?: boolean;         // Also load blocks for fallbackLocale (default: false)
  unloadUnusedBlocks?: boolean;      // Free a block when its usage counter hits 0 (default: false)
  retry?: RetryOptions;              // Retry a failed block load (default: no retry)
}

interface RetryOptions {
  attempts?: number;                 // Total attempts including the first (default: 3)
  backoff?: (attempt: number) => number; // Delay in ms after failed attempt `n` (default: 100·2^(n−1))
  timeout?: number;                  // Cap on a single attempt, ms
}
```

**Parameters:**
- `options` (object):
  - `locale` (`Locale`): Initial application language.
  - `fallbackLocale` (`Locale`, optional): Fallback language. **Defaults to `''` (an empty string), i.e. fallback is disabled.** When set, `t()` retries a missing key in this locale before reporting it as missing.
  - `loaders` (`LocaleLoaderSource`, optional): A single package-level loader collection or an array of such collections.
  - `plugins` (`FintI18nPlugin[]`, optional): Array of plugins to extend functionality.
  - `preloadFallback` (`boolean`, optional, default `false`): When `true`, every `loadBlock()` also loads the same block for `fallbackLocale`. Without it, fallback only works against messages that happen to be already loaded.
  - `unloadUnusedBlocks` (`boolean`, optional, default `false`): When `true`, a block is removed from memory (messages + compilation cache) once its usage counter drops to zero (the last component that requested it via `useI18nScope` is unmounted). See [Blocks → Lifecycle and Memory](./blocks.md#lifecycle-and-memory).
  - `retry` (`RetryOptions`, optional): Retry a loader that failed. Off by default: a loader gets a single attempt. See [Retrying a failed load](#retrying-a-failed-load).

**Returns:** A `FintI18n<Schema>` instance.

#### Typed message keys (`Schema`)

`createFintI18n<Schema>()` (and `useFintI18n<Schema>()`) accept an optional message-schema generic. When provided, `t()` autocompletes literal keys while still accepting arbitrary strings for dynamically built keys:

```typescript
interface AppSchema {
  common: { welcome: string; user: { profile: string } };
  files: { one: string; other: string };
}

const i18n = createFintI18n<AppSchema>({ locale: 'en' });

i18n.t('common.welcome')        // ✅ autocompleted
i18n.t('common.user.profile')   // ✅
i18n.t('files')                 // ✅ a set of plural forms is a leaf
i18n.t(`common.${dynamic}`)     // ✅ still allowed (falls back to `string`)
```

Both `interface` and `type` work as a schema. Autocompletion offers the literal
keys; arbitrary strings stay assignable, so a typo is **not** a compile error —
`t()` accepts any string by design, for dynamically built keys.

Related exported types:

```typescript
type MessagePrimitive = string | number | boolean;
type MessageFunction = (params?: Record<string, any>) => string;

interface MessageSchema { [key: string]: MessagePrimitive | MessageFunction | MessageSchema }
type MessageValue = MessagePrimitive | MessageFunction | MessageSchema;

// The schema generic constraint: any object type, so `interface` works too
type MessageSchemaConstraint = Record<string, any>;

// All leaf keys of a schema in dot-notation: { common: { welcome: string } } → 'common.welcome'
type MessageKeys<S>;
// The key type accepted by t(): literal schema keys | (string & {})
type MessageKey<S>;
// The key type accepted by tm(): paths to nested dictionaries, not leaves | (string & {})
type MessageNamespace<S>;
```

#### Loaders Contract

```typescript
type LocaleBlockLoader = () => Promise<{ default: MessageValue } | MessageValue>;
type LocaleBlockLoaders = LocaleBlockLoader | LocaleBlockLoader[];

type LocaleLoaderCollection = {
  [locale: Locale]: {
    [blockName: string]: LocaleBlockLoaders;
  };
};
```

- `LocaleLoaderCollection` is convenient to export from a package as a ready-to-use i18n artifact.
- `LocaleLoaderSource` allows passing either a single collection or an array of collections to `createFintI18n()`.
- A loader may resolve either to the messages directly or to a module namespace with a `default` export (e.g. `() => import('./en.json')`) — the `default` is unwrapped automatically. A plain object that has other keys next to `default` is a dictionary and is kept whole.
- If a single `blockName` has multiple loaders, they are executed sequentially and their results are merged in the order of declaration.
- If the same `blockName` comes from multiple package collections, the final order of loaders preserves the order in the `loaders: [...]` array.

---

## Composables (Vue 3)

### `useFintI18n()`

Provides access to the current i18n instance inside Vue components. Imported from `@feugene/fint-i18n/vue`.

```typescript
function useFintI18n<Schema extends MessageSchemaConstraint = any>(): FintI18n<Schema>;
```

**Returns:** A `FintI18n` instance, providing access to the reactive locale and translation methods. Throws if `installI18n()` was not called for the app.

### `useI18nScope(blocks, options?)`

An asynchronous composable to manage the scope of translation blocks in a component. Imported from `@feugene/fint-i18n/vue`.

```typescript
async function useI18nScope(
  blocks: string | readonly string[],
  options?: UseI18nScopeOptions,
): Promise<I18nScope>;

interface UseI18nScopeOptions {
  /**
   * Prefix keys with the block name: t('login') → t('auth.login').
   * Works only with a single concrete block (not a pattern).
   */
  prefix?: boolean;
}

interface I18nScope {
  t: (key: string, params?: Record<string, any>) => string;
  locale: ComputedRef<Locale>;
  setLocale: (l: Locale) => Promise<void>;
}
```

**Parameters:**
- `blocks` (`string | readonly string[]`): Name of the block or an array of block names required by the component. Wildcard patterns (`prefix.*`, `prefix.**`) are supported.
- `options.prefix` (`boolean`, optional): When `true` and a single concrete block is passed, `scope.t('key')` is automatically prefixed with the block name. Ignored (with a console warning) for multiple blocks or patterns.

**Features:**
- Automatically loads specified blocks when the component is set up, and registers/unregisters their usage (reference counting) around the component lifecycle.
- Must be used with `await` in `<script setup>` (requires `Suspense` in a parent component).

### `useI18nScopeSync(blocks, options?)`

Synchronous variant of `useI18nScope` — does **not** require `<Suspense>`. Blocks load in the background; a `ready` flag signals completion. Imported from `@feugene/fint-i18n/vue`.

```typescript
function useI18nScopeSync(
  blocks: string | readonly string[],
  options?: UseI18nScopeOptions,
): I18nScopeSync;

interface I18nScopeSync extends I18nScope {
  /** Becomes `true` once loading has settled — in every outcome. */
  ready: Ref<boolean>;
  /** The reason a block failed to load, otherwise `null`. */
  error: Ref<unknown>;
}
```

If every block is already loaded — after `hydrate()`, or when another component has asked for it — `ready` is `true` from the start. During server rendering the component [waits for its blocks](./ssr.md#on-the-server).

Before `ready` turns `true`, `t()` returns keys that resolve as blocks arrive (the directive/`t()` are reactive, so the UI updates automatically).

A failing block does not leave the scope loading forever: `ready` becomes `true` either way and `error` carries the reason (it also goes to the `onError` hook, or to `console.error` when nobody subscribed). Gate a spinner on `ready`, and a fallback on `error`.

### `useI18nFormat()`

Number and date formatters bound to the current locale. Imported from `@feugene/fint-i18n/vue`.

```typescript
function useI18nFormat(): I18nFormatters;

interface I18nFormatters {
  n: (value: number | bigint, options?: Intl.NumberFormatOptions) => string;
  d: (value: Date | number | string | null | undefined, options?: Intl.DateTimeFormatOptions) => string;
}
```

The locale is read at call time, so results inside a template or `computed` recompute after `setLocale()`. One formatter set is shared per instance — calling the composable in many components allocates nothing extra. See [Number and Date Formatting](#number-and-date-formatting).

---

## `FintI18n` Instance (Core API)

Methods available on the `FintI18n` class instance.

### `locale`

```typescript
readonly locale: WritableComputedRef<Locale>;
```

Reactive current locale. **Reading** is reactive (`i18n.locale.value`).

> [!WARNING]
> Direct assignment (`i18n.locale.value = 'ru'`) is **deprecated**: it delegates to `setLocale()` and logs a one-time warning. Call `setLocale()` directly instead — it also awaits the loading of used blocks before switching.

### `messages`

```typescript
readonly messages: Readonly<Record<Locale, MessageSchema>>;
```

Read-only view of the loaded dictionaries. Mutate only through `mergeMessages()` / `loadBlock()`.

### `t(key, params, options)`

The main method for retrieving a translation.

```typescript
declare function t(
  key: MessageKey<Schema>,
  params?: Record<string, any>,
  options?: TranslateOptions,
): string;

interface TranslateOptions {
  /** Override the instance `fallbackLocale` for this call only. */
  fallbackLocale?: Locale;
}
```

- **`key`** (string): Full path to the key (e.g., `common.welcome`).
- **`params`** (object, optional): Parameters for interpolation. Supports `Ref` values (they are unwrapped).
- **`options`** (object, optional):
  - **`fallbackLocale`** (`Locale`): Fallback locale for this call, taking precedence over the instance-level `fallbackLocale`. If the key is missing in the current locale, it is looked up here.
- **Returns:** the resolved string, or the `key` itself if it cannot be resolved in the current or fallback locale (a missing-key report is emitted once per `locale:key`).

### `setLocale(locale)`

Changes the current application locale. Before switching it awaits loading of the blocks **registered** as used and not yet loaded for the target locale, so none of them shows raw keys. A block nobody registered, such as one loaded with a bare `loadBlock()`, is not among them — see [Blocks → Manual Loading](./blocks.md#2-manual-loading-loadblock). Concurrent calls are coalesced — only the last requested locale is applied. Asking for the current locale counts too: it cancels a switch that is still loading.

```typescript
declare function setLocale(locale: Locale): Promise<void>;
```

- **`locale`** (`Locale`): The new locale code.

### `loadBlock(blockName, locale?)`

Asynchronously loads the specified message block — for one locale. It does not register the usage, so `setLocale()` will not load the block for the next one; pair it with `registerUsage()` if the text stays on screen.

```typescript
declare function loadBlock(blockName: string, locale?: Locale): Promise<void>;
```

- **`blockName`** (string): Name of the block to load. Wildcard patterns (`prefix.*`, `prefix.**`) are expanded and their matched blocks are loaded in parallel.
- **`locale`** (`Locale`, optional): If not specified, loads for the current locale. When `preloadFallback` is enabled, the block is also loaded for `fallbackLocale`; a failure of that second load goes to `onError` but does not reject the promise, unless the requested locale has no loader for the block and the fallback dictionary is the only one.

**Loader Resolving Rules:**
- First, it looks for an exact `blockName` match.
- If an exact block is not found and the name contains a dot, it looks for the nearest parent block (`pages.articles.comments` → `pages.articles` → `pages`).
- If the locale carries subtags and has no such loader, they are dropped one at a time: `zh-Hant-TW` → `zh-Hant` → `zh`. The script is looked up even if the tag does not name it: `zh-TW` → `zh-Hant` → `zh`.
- If multiple loaders are found for a block, they are executed sequentially.

### `addLoaders(source)`

Registers additional loaders after the instance has been created (micro-frontends, dynamically attached modules). Clears the wildcard-pattern expansion cache.

```typescript
declare function addLoaders(source: LocaleLoaderSource): void;
```

> A pattern is expanded again on its next use and picks up the new blocks. A registration that has already happened does not grow — see [Blocks → Wildcard Registration](./blocks.md#wildcard-registration-prefix-and-prefix).

### `getKnownLocales()`

Returns the locales known from the registered loaders. Reading is reactive, as with `getAvailableLocales()`.

```typescript
declare function getKnownLocales(): readonly Locale[];
```

### `getAvailableLocales()`

Returns every locale that can be switched to: the loaders' locales **plus** the
ones whose messages are already merged. An application that builds dictionaries
with `mergeMessages()` has no loaders at all, so `getKnownLocales()` would answer
`[]` for it — this is the method a language switcher wants.

```typescript
declare function getAvailableLocales(): Locale[];
```

Reading is reactive: called inside a `computed` or a template, it recomputes when
a new locale appears.

A region served by [the loaders of its base language](./blocks.md#regional-subtags)
is not listed separately: with loaders for `en` and `ru`, the list stays
`['en', 'ru']` in `ru-RU` too. A region with loaders of its own is listed. To mark
the active item, match the current locale instead of comparing strings:

```typescript
import { negotiateLocale } from '@feugene/fint-i18n/core';

const available = i18n.getAvailableLocales(); // ['en', 'ru']
const active = negotiateLocale(i18n.locale.value, available); // 'ru' for 'ru-RU'
```

### `te(key, locale?)`

Whether a translation exists.

```typescript
declare function te(key: MessageKey<Schema>, locale?: Locale): boolean;
```

This is the only honest way to ask the question. Comparing `t(key)` with the key
lies on a message whose value happens to equal its own key — a real case in
technical dictionaries of codes and identifiers.

Without an explicit `locale` the same resolution as `t()` applies: the current
locale, then `fallbackLocale`. With one, only that locale is checked.

The acceptance rules match `t()` exactly: strings, numbers, booleans, message
functions and sets of plural forms all count as existing; a namespace does not.

### `tm(key, locale?)`

The raw message subtree, for cases where translations are data rather than text:
menu items, table columns, lists.

```typescript
declare function tm(key: MessageNamespace<Schema>, locale?: Locale): Readonly<MessageSchema> | undefined;
```

```typescript
for (const [name, label] of Object.entries(i18n.tm('common.menu') ?? {})) {
  // …
}
```

Returns `undefined` for a leaf — a leaf is read with `t()`. A set of plural forms
is a leaf too, even though it is an object.

The subtree is `readonly`: mutating it would bypass `mergeMessages()` and leave
the compilation cache stale. Locale resolution follows the same rule as `te()`.

### `mergeMessages(locale, blockName, messages)`

Manually adds messages to the store (used internally by `loadBlock`; useful for SSR hydration or tests).

```typescript
declare function mergeMessages(locale: Locale, blockName: string, messages: MessageValue): void;
```

- **`locale`** (`Locale`): Locale.
- **`blockName`** (string): Block name (may be dotted, e.g. `pages.articles`).
- **`messages`** (object | string | function): Messages to merge for that block.

Overwriting a message that is already on screen re-renders **everything** showing
it — including components that never read it from the dictionary and got it from
the compilation cache instead. The same holds for `unloadBlock()`. The signal is a
shared one: whatever the overwrite did not concern re-renders too. A block's first
load is not affected — nothing had been compiled from it yet, so it triggers no
re-render.

### `isBlockLoaded(blockName, locale?)`

Returns whether a block is already loaded for the given locale — by itself or as part of a loaded parent. A parent does not count if a closer loader would serve the block: that loader has not run yet. For a wildcard pattern the answer is about all the blocks it expands to. The answer is **not reactive**: a component that shows it has to ask again after a load or a locale switch.

```typescript
declare function isBlockLoaded(blockName: string, locale?: Locale): boolean;
```

### `unloadBlock(blockName, locale?)`

Removes a block from memory: deletes its message subtree, invalidates the compilation cache, and clears the loaded mark (a subsequent `loadBlock` reloads it).

```typescript
declare function unloadBlock(blockName: string, locale?: Locale): void;
```

> If a block was loaded through a parent loader (e.g. `pages.articles` resolved to `pages`), unload it by the **loaded (parent) block name**. The whole subtree goes, together with the loaded marks of nested blocks.

### Usage counting: `registerUsage` / `registerBlocks` / `unregisterUsage`

Reference counting that drives lazy loading in `setLocale()` (via `loadUsedBlocks`) and optional unloading (`unloadUnusedBlocks`). `useI18nScope` calls these for you; use them directly outside components.

```typescript
declare function registerUsage(blockName: string): void;   // +1 (supports patterns)
declare function registerBlocks(blockNames: readonly string[]): void; // registerUsage for each
declare function unregisterUsage(blockName: string): void;   // -1 (supports patterns)
```

Wildcard patterns (`prefix.*`, `prefix.**`) are expanded to concrete block names. `unregisterUsage` decrements exactly the children that `registerUsage` incremented, even if `addLoaders()` has extended the pattern in between. An `unregisterUsage` without a matching registration does nothing.

### `loadUsedBlocks(locale)`

Loads every registered-and-still-used block that is not yet loaded for `locale`, looping until convergence (blocks registered mid-load are picked up on the next iteration). A single block's failure does not cancel the others — failures are reported via the `onError` hook.

```typescript
declare function loadUsedBlocks(locale: Locale): Promise<void>;
```

### `markBlockLoaded(blockName, locale)`

Low-level: marks a block as loaded for a locale (used internally after a successful load). Call directly only when you inject messages via `mergeMessages()` and want the block treated as loaded (e.g. SSR hydration).

```typescript
declare function markBlockLoaded(blockName: string, locale: Locale): void;
```

### `dispose()`

Releases the instance: uninstalls plugins, drops **all** hook subscriptions, and clears the dictionaries, the compilation cache and the block bookkeeping. Call when a per-request/SSR instance is no longer needed.

After `dispose()` the instance is empty rather than broken: `t()` returns keys, and a load that was still in flight is discarded instead of repopulating the store. Calling it twice is safe.

```typescript
declare function dispose(): void;
```

### `hooks.on(name, callback)`

Subscribes to i18n lifecycle hooks.

```typescript
declare function on<K extends keyof FintI18nHooks>(name: K, fn: FintI18nHooks[K]): () => void;
```

**Returns:** An unsubscribe function.

**Available hooks (`FintI18nHooks`):**

| Hook | Payload | When |
| --- | --- | --- |
| `afterInit` | `void` | Emitted synchronously at the end of the constructor (only plugins can subscribe in time). |
| `onLocaleChange` | `{ locale, previous }` | After the active locale changes. With `previous === locale` — when a switch still in progress is cancelled by going back. |
| `beforeLoadBlock` | `{ block, locale }` | Before a block's loaders run. |
| `afterLoadBlock` | `{ block, locale, messages }` | After a block finished loading. |
| `onMissingKey` | `{ key, locale }` | A key could not be resolved (deduped per `locale:key`). |
| `onTranslate` | `{ key, params?, result, fallbackLocale? }` | On every `t()` call; a handler may rewrite `result`. `fallbackLocale` is set when `result` came from it. |
| `onFallback` | `{ key, locale, fallbackLocale }` | The fallback locale produced the translation; the current one has no such key. Follows `onTranslate`; silent if a handler cleared `fallbackLocale` there. |
| `onRetry` | `{ block, locale, attempt, error }` | A loader failed and another attempt follows. |
| `onError` | `{ error, block?, locale? }` | A block failed to load, by any path. With no subscriber, errors go to `console.error`. |
| `onWarning` | `{ code, message, context? }` | A configuration problem. With no subscriber, warnings go to `console.warn`. |

---

## Devtools

```typescript
import { createDevtools } from '@feugene/fint-i18n/devtools'

declare function createDevtools(i18n?: FintI18n, options?: DevtoolsOptions): FintI18nDevtools;
```

Runtime debugging: a state snapshot, an event timeline and a
`window.__FINT_I18N_DEVTOOLS__` bridge for the console and for e2e. A separate
subpath the core knows nothing about; zero bytes in production when wired
through a dynamic import.

The full picture is in [Devtools](./devtools.md).

## `v-t` Directive

A Vue directive for high-performance translation output. Registered by `installI18n` (as `v-t` by default).

```typescript
type VTDirectiveValue = string | { path: string, params?: Record<string, any> };
```

**Syntax:**
- `v-t="'block.key'"` — simple output.
- `v-t="{ path: 'block.key', params: { name: 'John' } }"` — with parameters.

**Reactivity (default):**
- The element text is **reactive**: it re-renders when the locale changes and when lazily loaded blocks arrive (via a per-element `watchEffect`). This is the default behavior — no modifier needed.

**Modifiers:**
- `.once`: Render the translation **once**, with no reactivity. Subsequent locale/param/block changes are ignored — use it for static labels where you want to skip the reactive overhead.
- `.preserve`: If the key cannot be resolved (i.e. `t()` returns the key itself), keep the element's current text instead of overwriting it with the raw key. Useful to avoid a flash of raw keys before a block finishes loading.

```vue
<span v-t="'common.welcome'" />          <!-- reactive -->
<span v-t.once="'brand.name'" />         <!-- rendered once, no reactivity -->
<span v-t.preserve="'lazy.title'" />     <!-- keeps current text until the key resolves -->
```

**SSR:**
- The directive implements `getSSRProps`, so during server-side rendering it emits the translated text as `textContent`. Ensure the required blocks are loaded before rendering on the server (e.g. `await i18n.loadBlock(...)` / `loadUsedBlocks()`).
- This works for an empty element only. If the element has content, Vue renders the content on the server and the translation appears on the client — see [Server-Side Rendering](./ssr.md#contract-and-limits).

---

## Vue Plugin (`installI18n`)

Registers the `FintI18n` instance in a Vue application: provides it via `provide/inject`, optionally registers global properties (`$t`, `$i18n`) and the `v-t` directive. Imported from `@feugene/fint-i18n/vue`.

```typescript
import type { App } from 'vue'

type GlobalInstallFn = (app: App, i18n: FintI18n) => void

interface InstallI18nOptions {
  /**
   * Controls registration of the `v-t` directive.
   * - `string` — register the directive under the given name (e.g. `'i18n'` → `v-i18n`).
   * - `true` or omitted — register under the default name `'t'` (`v-t`).
   * - `false` — do not register the directive.
   */
  directive?: string | boolean

  /**
   * Controls registration of global properties (`$t`, `$i18n`).
   * - function — called instead of the default registration; you implement
   *   the binding yourself (e.g. expose a different name or attach extra utilities);
   * - `true` — performs the default registration (`app.config.globalProperties.$t = i18n.t`,
   *   `app.config.globalProperties.$i18n = i18n`);
   * - `false` — nothing is registered.
   * If the option is omitted, defaults to `true`.
   */
  globalInstall?: boolean | GlobalInstallFn
}

declare function installI18n(app: App, i18n: FintI18n, options?: InstallI18nOptions): void
```

**Behavior:**
- Always calls `app.provide(FINT_I18N_KEY, i18n)`, so `useFintI18n()` and `useI18nScope()` work regardless of `globalInstall`.
- The effective value of `globalInstall` is `options.globalInstall ?? true`.
- If a function is passed, it fully replaces the default registration — neither `$t` nor `$i18n` will be set automatically.

#### Examples

Default registration (equivalent to omitting the option):

```typescript
installI18n(app, i18n) // registers $t, $i18n and the v-t directive
```

Disable global properties (recommended when using only composables / the `v-t` directive):

```typescript
installI18n(app, i18n, { globalInstall: false })
```

Custom registration — for example, expose under different names or add helpers:

```typescript
import { installI18n } from '@feugene/fint-i18n/vue'

installI18n(app, i18n, {
  globalInstall: (app, i18n) => {
    app.config.globalProperties.$tr = i18n.t
    app.config.globalProperties.$i18n = i18n
    app.config.globalProperties.$locale = i18n.locale
  },
})
```

Customize the directive name or disable it:

```typescript
installI18n(app, i18n, { directive: 'i18n' }) // v-i18n="..."
installI18n(app, i18n, { directive: false })  // do not register the directive
```

### `createFintI18nPlugin(i18n, options?)`

A conventional Vue plugin wrapper around `installI18n`, for the idiomatic `app.use()` form. Imported from `@feugene/fint-i18n/vue`.

```typescript
declare function createFintI18nPlugin(i18n: FintI18n, options?: InstallI18nOptions): Plugin;
```

```typescript
import { createFintI18n } from '@feugene/fint-i18n/core'
import { createFintI18nPlugin } from '@feugene/fint-i18n/vue'

const i18n = createFintI18n({ locale: 'en' })
app.use(createFintI18nPlugin(i18n, { globalInstall: false }))
```

---

## Global Properties

When registered via `installI18n(app, i18n)` from `@feugene/fint-i18n/vue` with `globalInstall` enabled (default), the following are available in templates:

- **`$t`**: Global equivalent of the `t()` function.
- **`$i18n`**: Access to the i18n instance.

> [!TIP]
> If `globalInstall: false` is passed, `$t`/`$i18n` are not registered. Use `useFintI18n()` / `useI18nScope()` or pass a custom registration function to expose properties under your own names.

### Opt-in global type augmentation

Registering `$t`, `$i18n`, and `v-t` at runtime does **not** by itself make them type-check in templates. The global TypeScript augmentation (`ComponentCustomProperties.$t` / `$i18n` and the `v-t` directive types) is now **opt-in** — import it once, e.g. in your app entry or a `*.d.ts`:

```typescript
import '@feugene/fint-i18n/vue/global-types'
```

> [!IMPORTANT]
> This augmentation used to be applied automatically. If you relied on template typings for `$t`/`$i18n`/`v-t`, add the import above after upgrading. See the [installation migration note](./installation.md#migration-global-type-augmentation-is-now-opt-in).

---

## Template Interpolation

Messages are compiled to functions (no `new Function`, CSP-safe). Placeholder syntax:

- `{name}` — substitutes a parameter. Names may contain Latin letters, digits, `_`, `.` and `-`.
- A missing or `null`/`undefined` parameter leaves the placeholder text as-is.
- `{{` and `}}` — **escaping**: rendered as literal `{` and `}`.

```typescript
i18n.t('greeting', { name: 'Alex' }) // "Hello, {name}!" → "Hello, Alex!"
i18n.t('literal')                    // "Use {{name}} as a placeholder" → "Use {name} as a placeholder"
```

---

## Pluralization

Plural forms are the **shape of the value**: an object whose keys are all form
keys. `t()` picks the form by the `count` parameter (or `n`) through
`Intl.PluralRules` — there is no separate method and no special syntax inside
the string.

```typescript
i18n.mergeMessages('ru', 'cart', {
  items: {
    '=0':    'корзина пуста',
    'one':   '{count} товар',
    'few':   '{count} товара',
    'many':  '{count} товаров',
    'other': '{count} товара',
  },
})

i18n.t('cart.items', { count: 0 })  // "корзина пуста"
i18n.t('cart.items', { count: 1 })  // "1 товар"
i18n.t('cart.items', { count: 3 })  // "3 товара"
i18n.t('cart.items', { count: 11 }) // "11 товаров"
```

### Form Keys

A key is either a CLDR category — `zero`, `one`, `two`, `few`, `many`, `other` —
or an exact value `=N`, which is checked before categories and accepts negative
and fractional numbers (`=0`, `=-1`, `=1.5`).

`other` is required: it is the form every locale and every count can fall back
to. A set without it still works but warns at compile time.

```typescript
type PluralCategory = 'zero' | 'one' | 'two' | 'few' | 'many' | 'other';
type PluralFormKey = PluralCategory | `=${number}`;

type PluralForms =
  & { other: string }
  & Partial<Record<Exclude<PluralCategory, 'other'>, string>>
  & Partial<Record<`=${number}`, string>>;
```

Which forms a locale actually needs: `en` uses `one` and `other`; `ru` uses
`one`, `few`, `many` and `other`; `ja` uses only `other`. Ask the runtime with
`getPluralCategories(locale)`.

### What Is and Is Not a Set of Forms

An object is a set of forms only when **every** key is a form key. An ordinary
namespace is therefore never mistaken for one, and no character in a message
string has special meaning:

```typescript
{ one: '{n} file', other: '{n} files' }   // forms → t('files', { n: 2 })
{ save: 'Save', cancel: 'Cancel' }        // namespace → t('actions.save')
'Name | Email'                            // plain text, always rendered whole
```

A set of forms is a leaf for the key type as well: `t('files')` is offered by
autocompletion, `t('files.one')` is not — though it still resolves at runtime as
an ordinary nested key.

### Counts

- The count is read from `params.count`, falling back to `params.n`.
- Numeric strings (`'3'`) and `bigint` (`3n`) are coerced.
- Any other type — and an absent count — selects `other`.

### Which Locale's Rules Apply

The rules are those of **the locale the message came from**, not of the current
one. A message resolved through `fallbackLocale` keeps the rules of the fallback
— the text and its grammar stay together.

Rules and the branch map are resolved once, when the message is first used; the
chosen branch is then memoised per count, so a repeated call costs a lookup and
a call. Helpers are exported from `@feugene/fint-i18n/core`:

```typescript
function isPluralForms(value: unknown): value is Record<string, string>;
function compilePluralForms(forms: Record<string, string>, locale?: Locale): MessageFunction;
function getPluralRules(locale?: Locale): Intl.PluralRules;
function getPluralCategories(locale?: Locale): PluralCategory[];
function selectPluralCategory(locale: Locale | undefined, count: number): PluralCategory;
function clearPluralCache(): void;
```

Without a locale the English rules are used.

---

## Number and Date Formatting

Formatters are not methods of the instance: they live in a separate module, so an application that never formats numbers does not pay for them. Imported from `@feugene/fint-i18n/core`.

```typescript
function createFormatters(getLocale: () => Locale): I18nFormatters;
function formatNumber(locale: Locale, value: number | bigint, options?: Intl.NumberFormatOptions): string;
function formatDate(locale: Locale, value: Date | number | string | null | undefined, options?: Intl.DateTimeFormatOptions): string;
function getNumberFormat(locale: Locale, options?: Intl.NumberFormatOptions): Intl.NumberFormat;
function getDateTimeFormat(locale: Locale, options?: Intl.DateTimeFormatOptions): Intl.DateTimeFormat;
function clearFormatterCache(): void;
```

```typescript
const { n, d } = createFormatters(() => i18n.locale.value)

n(1234567.891)                                    // "1,234,567.891" (en)
n(42.5, { style: 'currency', currency: 'USD' })   // "$42.50"
d(Date.now(), { dateStyle: 'long' })              // "August 4, 2026"
```

In components use [`useI18nFormat()`](#usei18nformat) — the same pair, resolved from the injected instance.

### Caching

Building an `Intl` formatter is the expensive part — roughly 11× more expensive than a format call. Instances are cached by locale plus options; `getNumberFormat`/`getDateTimeFormat` expose the cached instance for `formatToParts` and similar.

The cache is bounded (64 entries per kind) and evicts a random entry when full, so generated options cannot grow it without bound.

### Edge Cases

- `d()` accepts a `Date`, a timestamp or a string parsed by `new Date()`. `null` and `undefined` render as an empty string (an optional field is not an error); any other invalid value is returned as-is with a warning. `d()` never throws — formatting must not break a render.
- Invalid `Intl` options (a `currency` style without a `currency` code, for instance) are reported and dropped: the value is formatted without them rather than crashing the render.
- A locale that is not a valid BCP 47 tag falls back to `en` with a warning. `Locale` in this library is an arbitrary key, and a bad tag must not break translation.

---

## Locale Negotiation

Free functions imported from `@feugene/fint-i18n/core`. An application that picks
its locale some other way does not bundle them.

```typescript
function negotiateLocale(
  requested: readonly Locale[] | Locale | undefined,
  available: readonly Locale[],
  fallback?: Locale,
): Locale | undefined;

function parseAcceptLanguage(header: string): Locale[];
```

`negotiateLocale` answers one question: given what the user wants and what you
actually have, which locale should start?

```typescript
import { negotiateLocale } from '@feugene/fint-i18n/core';

const locale = negotiateLocale(navigator.languages, ['en', 'ru'], 'en');
const i18n = createFintI18n({ locale, fallbackLocale: 'en', loaders });
```

Each requested tag runs a full cascade before the next one gets a turn:

1. an exact match;
2. a more specific variant of the same tag — `ru` matches `ru-RU`;
3. the same two steps with the last subtag dropped — `ru-RU` matches `ru`, and
   `zh-Hant-HK` tries `zh-Hant` before `zh`, so the script survives.

Locales written in the reader's script are tried first, even if the tag does not
name it: from `['zh-Hans', 'zh-Hant']`, `zh-TW` gets `zh-Hant` and `zh-CN` gets
`zh-Hans`. If there is none, another script of the same language still beats
another language.

**Request order beats exactness.** From `['ru-RU', 'en']` against `['en', 'ru']`
the result is `ru`, not `en`: the first tag is a stronger preference than the
second, even though the second matches exactly. Comparison is case-insensitive,
but the returned value is the entry from `available` in its original spelling —
that spelling is a dictionary key.

On the server there is no `navigator.languages`, so the preference list comes
from the request header:

```typescript
import { negotiateLocale, parseAcceptLanguage } from '@feugene/fint-i18n/core';

const requested = parseAcceptLanguage(req.headers['accept-language'] ?? '');
const locale = negotiateLocale(requested, ['en', 'ru'], 'en');
```

`parseAcceptLanguage` sorts by `q` (defaulting to `1`), keeps header order for
equal weights, and drops both `*` and any tag with `q=0` — the latter is an
explicit refusal, not a weak preference.

> If you render on the server, send the chosen locale to the client in your
> payload instead of deriving it again there. The header is not available to
> browser JavaScript and `navigator.languages` is not identical to it; deriving
> it twice risks a hydration mismatch.

---

## SSR Snapshot and Hydration

Free functions imported from `@feugene/fint-i18n/core`. An application that never
renders on the server does not bundle them.

```typescript
interface FintI18nSSRState {
  messages: Record<Locale, MessageSchema>;
  blocks: Record<Locale, string[]>;
}

function getSSRState(i18n: FintI18n, options?: { locales?: Locale[] }): FintI18nSSRState;
function hydrate(i18n: FintI18n, state: FintI18nSSRState): void;
```

- `getSSRState()` captures what the server loaded: the messages and the names of
  the blocks already fetched. Pass `locales` to narrow the payload to the locale
  that was actually rendered.
- `hydrate()` replays that snapshot into a client instance **before** mounting,
  marking the blocks as loaded so nothing is fetched twice.
- `getLoadedBlocks(): Record<Locale, string[]>` on the instance backs the snapshot
  and can be used on its own.

The full recipe, including the contract and its limits, is in
[Server-Side Rendering](./ssr.md).

---

## Retrying a failed load

A loader that throws leaves its block unloaded. Nothing retries on its own:
`useI18nScope()` rejects once, `useI18nScopeSync()` records the reason in
`error` and stops. A single network blip on startup therefore leaves the user
looking at keys until something calls `loadBlock()` again.

`retry` makes the library do that itself:

```typescript
const i18n = createFintI18n({
  locale: 'en',
  loaders,
  retry: {
    attempts: 3,                          // total, including the first
    backoff: attempt => 100 * 2 ** attempt, // ms after failed attempt `attempt`: 200, 400
    timeout: 5000,                        // cap on one attempt
  },
})
```

Defaults, once `retry` is present: three attempts and a 100 · 2^(n−1) ms pause
(100, 200, 400). Omit `retry` entirely and behaviour is unchanged — one attempt,
no timeout.

### What exactly is retried

- **A loader, not a block.** If a block has several loaders and the second one
  fails, the first is not replayed — its messages are already merged.
- **The block promise stays the same.** Retries happen inside it, so concurrent
  `loadBlock()` calls keep sharing one promise and the loader is not invoked
  twice in parallel.
- **Only the final failure surfaces.** The rejection carries the last error, and
  `onError` fires once. Intermediate failures go to the `onRetry` hook.
- **`dispose()` stops the loop.** An instance released between attempts does not
  continue retrying.

### The timeout does not cancel anything

A loader is a plain `() => Promise`, with no way to abort it. `timeout` only
stops *waiting*: the attempt is treated as failed and the next one starts, while
the abandoned request may still complete in the background. Set it to bound the
wait, not to save the connection.
