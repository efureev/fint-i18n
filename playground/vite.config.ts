import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'
// Не по имени пакета: конфиг грузится до алиасов, и имя привело бы в `dist`.
import { fintI18nDevtools } from '../src/vite'
import UnoCSS from 'unocss/vite'
import { createRequire } from 'node:module'
import { fileURLToPath, URL } from 'node:url'

// Версия берётся из package.json, а не пишется в шаблоне: зашитая руками
// строка уже отставала от пакета на два минора.
const { version } = createRequire(import.meta.url)('../package.json')

export default defineConfig({
  define: {
    __FINT_I18N_VERSION__: JSON.stringify(version),
  },
  root: fileURLToPath(new URL('./', import.meta.url)),
  base: '/fint-i18n/',
  plugins: [
    vue(),
    UnoCSS({
      configFile: fileURLToPath(new URL('./uno.config.ts', import.meta.url)),
    }),
    // Плагин dev-сервера: панель devtools дописывает ключи прямо в словари.
    // `apply: 'serve'` внутри — в сборку витрины он не попадает.
    fintI18nDevtools({ locales: fileURLToPath(new URL('./src/i18n/locales', import.meta.url)) }),
  ],
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
      '@feugene/fint-i18n/core': fileURLToPath(new URL('../src/core/index.ts', import.meta.url)),
      // Keep the more specific `/vue/global-types` alias before `/vue`,
      // otherwise the `/vue` prefix would swallow it.
      '@feugene/fint-i18n/vue/global-types': fileURLToPath(new URL('../src/vue/global-types.ts', import.meta.url)),
      '@feugene/fint-i18n/vue': fileURLToPath(new URL('../src/vue/index.ts', import.meta.url)),
      '@feugene/fint-i18n/devtools': fileURLToPath(new URL('../src/devtools/index.ts', import.meta.url)),
      '@feugene/fint-i18n/plugins': fileURLToPath(new URL('../src/plugins/index.ts', import.meta.url)),
      '@feugene/fint-i18n/vite': fileURLToPath(new URL('../src/vite/index.ts', import.meta.url)),
    },
  },
  server: {
    port: 3000,
  },
})
