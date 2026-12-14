import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { gzipSync } from 'node:zlib'
import { farmAsset, farmIcon, farmPages } from '../resources/functions/drone/agriculture/workspace'

export function buildFarmWorkspace() {
  const root = mkdtempSync(join(tmpdir(), 'farm-views-'))
  const out = join(root, 'dist'), assets = join(root, 'public')
  try {
    mkdirSync(assets)
    const build = spawnSync('node_modules/.bin/stx', ['build', '--pages', 'resources/views', '--out', out,
      '--public', assets, '--no-cache', '--no-sitemap'], {
      encoding: 'utf8', timeout: 180000, env: { ...process.env, DRONE_FARM_BUILD: '1' },
    })
    if (build.error) throw build.error
    if (build.status !== 0) throw new Error(build.stderr + build.stdout)
    const files: Record<string, string> = { [farmIcon]: readFileSync('public' + farmIcon, 'utf8') }
    for (const page of ['farm', ...farmPages]) {
      const html = readFileSync(join(out, page + '.html'), 'utf8')
      if (!html.includes('Farm workspace') || html.includes('<FarmNavigation') || html.includes(process.cwd()))
        throw new Error('Incomplete farm build for ' + page)
      files[page === 'farm' ? '/' : '/' + page] = html
      for (const [, url] of html.matchAll(/(?:href|src)="(\/_stx\/[^"]+)"/g)) {
        if (!url || !farmAsset.test(url)) throw new Error('Unexpected stx asset')
        files[url] ??= readFileSync(join(out, url), 'utf8')
      }
    }
    return gzipSync(JSON.stringify(files)).toString('base64')
  }
  finally { rmSync(root, { recursive: true, force: true }) }
}
