import { expect, test } from 'bun:test'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { parseDiagnosticsJournal } from '../../resources/functions/drone/diagnostics/journal'
import { importSurveyField } from '../../resources/functions/drone/mapping/field'
import { utf8ByteLength } from '../../resources/functions/drone/shared/utf8'

const root = resolve(import.meta.dir, '../..')
const transpiler = new Bun.Transpiler({ loader: 'ts' })

function moduleFile(from: string, specifier: string): string | null {
  if (!specifier.startsWith('.')) return null
  const path = resolve(dirname(from), specifier)
  return [path, `${path}.ts`, join(path, 'index.ts')].find(file => file.endsWith('.ts') && existsSync(file) && statSync(file).isFile()) ?? null
}

/** Type-only imports and comments are gone after transpiling, so only code a page can run remains. */
function reachable(page: string, script: string): Map<string, string> {
  const modules = new Map<string, string>(), queue: [string, string][] = [[page, script]]
  while (queue.length) {
    const [file, source] = queue.pop()!
    for (const { path } of transpiler.scanImports(source)) {
      const next = moduleFile(file, path)
      if (!next || modules.has(next)) continue
      const text = readFileSync(next, 'utf8')
      modules.set(next, transpiler.transformSync(text))
      queue.push([next, text])
    }
  }
  return modules
}

test('no page can reach code that needs Bun or Buffer', () => {
  const found: string[] = []
  let pages = 0
  for (const name of new Bun.Glob('resources/**/*.stx').scanSync(root)) {
    const page = join(root, name)
    for (const [, script] of readFileSync(page, 'utf8').matchAll(/<script client[^>]*>([\s\S]*?)<\/script>/g)) {
      const modules = reachable(page, script!)
      if (modules.size) pages++
      for (const [file, code] of modules)
        if (/\b(?:Buffer|Bun)\s*\./.test(code)) found.push(`${name} reaches ${relative(root, file)}`)
    }
  }
  expect(pages).toBeGreaterThan(10)
  expect(found).toEqual([])
})

test('text size matches the encoded bytes, including pairs and lone surrogates', () => {
  for (const text of ['', 'plain', 'é', 'ह', '\u07FF\u0800', '🌾 field', '\uD83C', '\uDF3E', '\uD83Cx', '\uDF3E\uD83C', '\uD83C\uD83C\uDF3E'])
    expect(utf8ByteLength(text)).toBe(new TextEncoder().encode(text).length)
})

test('the field planner and diagnostics replay still refuse oversized text', async () => {
  expect(() => importSurveyField({}, 'é'.repeat(128 * 1024 + 1))).toThrow('256 KiB')
  await expect(parseDiagnosticsJournal('é'.repeat(2 * 1024 * 1024 + 1))).rejects.toThrow('4 MiB')
})
