# Using the Library (TS and Vue Templates)

After initializing the library, you can use it in all parts of your Vue 3 application.

## Using in Components (script setup)

To work within components, use the `useFintI18n` composable.

```vue
<script setup>
import { ref } from 'vue'
import { useFintI18n } from '@feugene/fint-i18n/vue'

// The translation method, the current language (read-only by convention) and the switch
const { t, locale, setLocale } = useFintI18n()

// Parameters for t() can be regular values or reactive (Ref)
const name = ref('John')
</script>

<template>
  <div>
    <!-- Simple key (block 'common', key 'welcome') -->
    <h1>{{ t('common.welcome', { name }) }}</h1>
    
    <p>{{ locale }}</p>
    <button @click="setLocale('ru')">RU</button>
    <button @click="setLocale('en')">EN</button>
  </div>
</template>
```

### `t(key, params, options)` Method

- **`key`** (string): Full path to the key, including the block name (e.g., `auth.login.title`).
- **`params`** (Record<string, any>, optional): Object with parameters to insert into the template.
- **`options`** (object, optional): Additional settings.
  - `fallbackLocale` (`Locale`): Fallback language for this specific call.

## Using in Templates (template)

### Global Property `$t`

The library registers a global property `$t`, available in all component templates:

```html
<p>{{ $t('common.save') }}</p>
<p>{{ $t('common.greeting', { name: 'User' }) }}</p>
```

### Directive `v-t`

The `v-t` directive allows you to set an element's text content declaratively. It writes to the DOM only when the text has actually changed.

```html
<!-- Simple key -->
<span v-t="'auth.login'"></span>

<!-- With parameters -->
<span v-t="{ path: 'common.welcome', params: { name: 'Admin' } }"></span>

<!-- .once modifier: render once and stop tracking language changes -->
<span v-t.once="'common.app_name'"></span>
```

## Working Outside of Components (Vanilla TS)

If you need to access translations outside of Vue components (e.g., in Pinia stores or a router), use the instance directly.

> [!IMPORTANT]
> To do this, you must save the instance during creation or obtain it via `useFintI18n()` where `inject()` works: in `setup()` or in a Pinia store.

```typescript
// src/store/user.ts
import { useFintI18n } from '@feugene/fint-i18n/vue'

export const useUserStore = defineStore('user', () => {
  const { t } = useFintI18n()
  
  const notify = () => {
    console.log(t('common.notification'))
  }
  
  return { notify }
})
```

## Plural Forms

Plural forms are an object whose keys are CLDR categories; the form is selected by the
`count` (or `n`) parameter. `t()` needs no separate method.

```vue
<script setup>
import { useFintI18n } from '@feugene/fint-i18n/vue'

const { t } = useFintI18n()
// files.count = { one: '{n} файл', few: '{n} файла', many: '{n} файлов', other: '{n} файла' }
</script>

<template>
  <p>{{ t('files.count', { n: 5 }) }}</p> <!-- 5 файлов -->
</template>
```

Selection uses `Intl.PluralRules` **of the message locale**: a message that came from
`fallbackLocale` keeps its own rules. Syntax: [defining-messages.md](./defining-messages.md#plural-forms).

## Number and Date Formatting

`useI18nFormat()` returns `n()` and `d()` bound to the current locale. The locale is read
at call time, so values re-render after `setLocale()`.

```vue
<script setup>
import { useI18nFormat } from '@feugene/fint-i18n/vue'

const { n, d } = useI18nFormat()
</script>

<template>
  <span>{{ n(1234.5, { style: 'currency', currency: 'EUR' }) }}</span>
  <time>{{ d(Date.now(), { dateStyle: 'long' }) }}</time>
</template>
```

Options are passed straight to `Intl.NumberFormat` / `Intl.DateTimeFormat`. Formatter
instances are cached by locale and options — building them is the expensive part.

Outside components, build the same pair from any locale source:

```typescript
import { createFormatters } from '@feugene/fint-i18n/core'

const { n, d } = createFormatters(() => i18n.locale.value)
```

## Plugins

The library provides an extensible plugin system. For a detailed description and usage examples of built-in and custom plugins, read the [Plugins](./plugins.md) section.

---

Full list of all functions, methods, and parameters is available in the [API Reference](./api.md).
