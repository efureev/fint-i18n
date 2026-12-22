import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'

/**
 * Дописывает расширения относительным импортам в собранных `.d.ts`.
 *
 * Исходники импортируют `./core`, и `tsc` переносит это в декларации как есть. У
 * потребителя с `moduleResolution: NodeNext` такой путь не разрешается, и пакет
 * «не экспортирует» ни одного имени.
 */
const typesDir = fileURLToPath(new URL('../dist/types/', import.meta.url))

for (const entry of readdirSync(typesDir, { recursive: true })) {
  if (!entry.endsWith('.d.ts')) continue

  const file = join(typesDir, entry)
  let source = readFileSync(file, 'utf8')

  // С конца: замена не сдвигает позиции, которые ещё впереди.
  for (const { fileName, pos } of ts.preProcessFile(source).importedFiles.reverse()) {
    if (!fileName.startsWith('.')) continue

    const target = resolve(dirname(file), fileName)
    const suffix = existsSync(`${target}.d.ts`) ? '.js' : '/index.js'
    if (suffix === '/index.js' && !existsSync(join(target, 'index.d.ts'))) {
      throw new Error(`${entry}: cannot resolve "${fileName}"`)
    }

    const end = source.indexOf(fileName, pos) + fileName.length
    source = source.slice(0, end) + suffix + source.slice(end)
  }

  writeFileSync(file, source)
}
