import { expect, test } from 'bun:test'
import { mkdtemp, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { log, registerTransport } from '@stacksjs/logging'
import { report } from '@stacksjs/logging/runtime'
import type { LogRecord } from '@stacksjs/logging'
import { renderTemplate } from '@stacksjs/stx'

const expectedHeadings: Record<string, string> = {
  diagnostics: 'Inspect what happened.',
  volumes: 'Stockpile volume analysis',
  application: 'Prescribed application',
  setup: 'Get your X500 and Pi 5 running cleanly.',
  incidents: 'Incident workspace',
  patrols: 'Patrol reviews',
  camera: 'Choose who the camera tracks.',
}

test('every view under resources/views renders cleanly without native error reporter noise', async () => {
  const root = resolve(import.meta.dir, '../..')
  const viewFiles = (await readdir(join(root, 'resources/views')))
    .filter(name => name.endsWith('.stx'))
    .sort()
  expect(viewFiles.length).toBeGreaterThanOrEqual(24)

  const directory = await mkdtemp(join(tmpdir(), 'drone-workspace-render-'))
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'report')
  const errors: LogRecord[] = []
  const detach = registerTransport({ name: 'workspace-render-observer', level: 'error', log: record => { errors.push(record) } })
  try {
    // Use the actual production global, with an observing transport rather than a mock reporter.
    Object.defineProperty(globalThis, 'report', { configurable: true, writable: true, value: report })
    report(new Error('workspace-render-observer-control'))
    await log.flush()
    expect(errors).toHaveLength(1)
    errors.length = 0

    for (const file of viewFiles) {
      const page = file.slice(0, -4)
      const html = await renderTemplate(join(root, 'resources/views', file), {
        injectCSS: false,
        options: {
          root: join(root, 'resources'),
          componentsDir: join(root, 'resources/components'),
          layoutsDir: join(root, 'resources/views/layouts'),
          partialsDir: join(root, 'resources/partials'),
          composablesDir: join(directory, 'composables'),
          storesDir: join(directory, 'stores'),
          stateDir: join(directory, 'stx'),
          envFile: false,
          strict: { enabled: true, bundlerFallback: 'error' },
        },
      })
      await log.flush()
      expect(html, `${file} should render viewport meta`).toContain('name="viewport"')
      expect(html, `${file} should not leak bare @stacksjs/browser import`).not.toContain("import '@stacksjs/browser'")
      const heading = expectedHeadings[page]
      if (heading) expect(html, `${file} heading`).toContain(heading)
      expect(errors, `${file} emitted native errors`).toEqual([])
    }
  }
  finally {
    detach()
    if (previous) Object.defineProperty(globalThis, 'report', previous)
    else Reflect.deleteProperty(globalThis, 'report')
    await rm(directory, { recursive: true, force: true })
  }
}, 90_000)
