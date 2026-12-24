import { spawnSync } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { gzipSync } from 'node:zlib'
import { farmAsset, farmIcon, farmPages, participantPages } from '../resources/functions/drone/agriculture/workspace'

// Match a complete directory component. A relative module such as
// agriculture/trial-client.ts can contain the checkout name "/trial".
export function assertPortableAsset(contents: string, directory: string) {
  const paths = new Set([directory, pathToFileURL(directory).pathname, JSON.stringify(directory).slice(1, -1)])
  for (const path of paths) {
    if (!path) throw new Error('Missing build directory')
    let offset = contents.indexOf(path)
    while (offset !== -1) {
      const end = offset + path.length
      if (end === contents.length || !/[\w.-]/.test(contents[end]!))
        throw new Error('Build path found in farm asset')
      offset = contents.indexOf(path, end)
    }
  }
}

export function buildFarmWorkspace(participantOnly = false) {
  const files = buildFarmPages(['farm', ...(participantOnly ? participantPages : farmPages)])
  return gzipSync(JSON.stringify(files)).toString('base64')
}

export function buildFarmPages(pages: ('farm' | 'marking' | typeof farmPages[number])[]) {
  const root = mkdtempSync(join(tmpdir(), 'farm-views-'))
  const out = join(root, 'dist'), assets = join(root, 'public')
  try {
    mkdirSync(assets)
    const views = join(root, 'views')
    mkdirSync(views)
    for (const page of pages) copyFileSync('resources/views/' + page + '.stx', join(views, page + '.stx'))
    const stxBin = Bun.which('stx')
    const build = stxBin
      ? spawnSync(stxBin, ['build', '--pages', views, '--concurrency', '1', '--out', out,
          '--public', assets, '--no-cache', '--no-sitemap'], {
          encoding: 'utf8', timeout: 180000, env: { ...process.env, DRONE_FARM_BUILD: '1' },
        })
      : spawnSync(process.execPath, ['x', '--bun', 'stx', 'build', '--pages', views, '--concurrency', '1', '--out', out,
          '--public', assets, '--no-cache', '--no-sitemap'], {
          encoding: 'utf8', timeout: 180000, env: { ...process.env, DRONE_FARM_BUILD: '1' },
        })
    if (build.error) throw build.error
    if (build.status !== 0 || build.signal)
      throw new Error('Farm stx build failed with status=' + build.status + ' signal=' + (build.signal ?? 'none') + '\n' + build.stderr + build.stdout)
    const files: Record<string, string> = { [farmIcon]: readFileSync('public' + farmIcon, 'utf8') }
    for (const page of pages) {
      const html = readFileSync(join(out, page + '.html'), 'utf8')
      if (!html.includes('Farm workspace') || html.includes('<FarmNavigation'))
        throw new Error('Incomplete farm build for ' + page)
      files[page === 'farm' ? '/' : '/' + page] = html
      for (const [, url] of html.matchAll(/(?:href|src)="(\/_stx\/[^"]+)"/g)) {
        if (!url || !farmAsset.test(url)) throw new Error('Unexpected stx asset')
        files[url] ??= readFileSync(join(out, url), 'utf8')
      }
    }
    for (const contents of Object.values(files)) assertPortableAsset(contents, process.cwd())
    return files
  }
  finally { rmSync(root, { recursive: true, force: true }) }
}
