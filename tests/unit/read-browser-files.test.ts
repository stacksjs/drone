import { expect, test } from 'bun:test'
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { readBrowserFiles } from '../../scripts/read-browser-files'

test('a browser behind a command link has all of its own files read and nothing outside them', async () => {
  const root = await mkdtemp(join(tmpdir(), 'drone-browser-files-'))
  try {
    const browser = join(root, 'opt/browser')
    await mkdir(join(browser, 'locales'), { recursive: true }); await mkdir(join(root, 'bin'))
    await writeFile(join(browser, 'launcher'), 'x'.repeat(10)); await writeFile(join(browser, 'browser'), new Uint8Array(5_000_000)); await writeFile(join(browser, 'locales/en.pak'), 'x'.repeat(7))
    await writeFile(join(root, 'outside'), new Uint8Array(1000)); await symlink(join(root, 'outside'), join(browser, 'linked'))
    await symlink(join(browser, 'launcher'), join(root, 'bin/browser'))
    expect(await readBrowserFiles(join(root, 'bin/browser'))).toMatchObject({ files: 3, bytes: 5_000_017 })
    await expect(readBrowserFiles(join(root, 'bin/missing'))).rejects.toThrow('ENOENT')
  }
  finally { await rm(root, { recursive: true, force: true }) }
})
