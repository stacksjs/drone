import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { gzipSync } from 'node:zlib'
import { writeCompletedArtifact } from '../../artifacts/completed-directory'
import { sha256Hex } from '../shared/digest'
import { farmAsset, farmIcon, farmPages, participantPages } from './workspace'

const repoRoot = resolve(import.meta.dir, '../../../..')

// Runs a command in its own detached POSIX process group and reaps the entire
// group on timeout or exit so stalled child processes cannot survive `spawnSync`.
const groupReaperScript = [
  'const { spawn } = require("node:child_process");',
  'const [timeoutMsRaw, cmd, ...args] = process.argv.slice(1);',
  'const timeoutMs = Number(timeoutMsRaw);',
  'const child = spawn(cmd, args, { stdio: "inherit", detached: true });',
  'const reap = () => { if (child.pid) { try { process.kill(-child.pid, "SIGKILL"); } catch {} try { process.kill(child.pid, "SIGKILL"); } catch {} } };',
  'let timedOut = false;',
  'const timer = setTimeout(() => { timedOut = true; reap(); }, timeoutMs);',
  'process.on("SIGTERM", () => { reap(); process.exit(143); });',
  'process.on("SIGINT", () => { reap(); process.exit(130); });',
  'child.on("error", err => { clearTimeout(timer); console.error(err.message); process.exit(1); });',
  'child.on("close", (code, signal) => { clearTimeout(timer); reap(); if (timedOut) process.exit(124); process.exit(code ?? (signal ? 1 : 0)); });',
].join('\n')

function runStxBuild(command: string, args: readonly string[], timeoutMs: number) {
  return spawnSync(process.execPath, ['-e', groupReaperScript, String(timeoutMs), command, ...args], {
    cwd: repoRoot,
    encoding: 'utf8',
    timeout: timeoutMs + 5000,
    killSignal: 'SIGKILL',
    env: { ...process.env, DRONE_FARM_BUILD: '1' },
  })
}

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
    for (const page of pages) copyFileSync(join(repoRoot, 'resources/views/' + page + '.stx'), join(views, page + '.stx'))
    const stxBin = Bun.which('stx')
    const stxArgs = ['build', '--pages', views, '--concurrency', '1', '--out', out,
      '--public', assets, '--no-cache', '--no-sitemap']
    const build = stxBin
      ? runStxBuild(stxBin, stxArgs, 180000)
      : runStxBuild(process.execPath, ['x', '--bun', 'stx', ...stxArgs], 180000)
    if (build.error) throw build.error
    if (build.status !== 0 || build.signal)
      throw new Error('Farm stx build failed with status=' + build.status + ' signal=' + (build.signal ?? 'none') + '\n' + build.stderr + build.stdout)
    const files: Record<string, string> = { [farmIcon]: readFileSync(join(repoRoot, 'public' + farmIcon), 'utf8') }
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
    for (const contents of Object.values(files)) assertPortableAsset(contents, repoRoot)
    return files
  }
  finally { rmSync(root, { recursive: true, force: true }) }
}

// Keep the same stx page and runtime on USB media and on the loopback server.
export type FarmDemoPage = 'marking' | 'demo' | 'mapping' | 'irrigation' | 'soil' | 'harvest' | 'moisture' | 'ground' | 'scouting'

export function exportFarmDemo(page: FarmDemoPage = 'demo') {
  return offlinePage(page)
}

// Keep private answer keys outside the public demo options.
export function exportObserverPage() {
  return offlinePage('trial')
}

const offlineCsp = '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; base-uri \'none\'; form-action \'none\'; script-src \'unsafe-inline\' \'unsafe-eval\' data:; style-src \'unsafe-inline\' data:; img-src data: blob:; connect-src \'none\'">'

function offlinePage(page: FarmDemoPage | 'trial') {
  const files = buildFarmPages([page])
  const inline = inlineAssets(files)
  // A single offline page has no sibling workspace routes; strip only the top-level site navigation header and external links.
  inline.on('header[data-site-nav]', { element(node) { node.remove() } })
  inline.on('a[href^="http://"],a[href^="https://"]', { element(node) { node.remove() } })
  return inline.transform(files['/' + page]!)
}

function inlineAssets(files: Record<string, string>) {
  return new HTMLRewriter()
    .on('head', {
      element(node) {
        node.prepend(offlineCsp, { html: true })
      },
    })
    .on('link[href],script[src]', {
      element(node) {
        const attribute = node.tagName === 'script' ? 'src' : 'href'
        const path = node.getAttribute(attribute)!
        assert((path === farmIcon || farmAsset.test(path)) && Object.hasOwn(files, path))
        const mime = path === farmIcon ? 'image/svg+xml' : path.endsWith('.css') ? 'text/css' : 'text/javascript'
        node.setAttribute(attribute, 'data:' + mime + ';base64,' + Buffer.from(files[path]!).toString('base64'))
      },
    })
}

export function participantEntries() {
  const pages = buildFarmPages(['farm', ...participantPages])
  const routes = new Map<string, string>([['/', 'index.html']])
  for (const page of participantPages) routes.set('/' + page, page + '.html')
  const entries = Array.from(routes, ([route, path]) => {
    const contents = inlineAssets(pages).on('a[href]', {
      element(node) {
        const href = node.getAttribute('href')!
        if (href.startsWith('#')) return
        const target = routes.get(href)
        if (target) node.setAttribute('href', target)
        else node.remove()
      },
    }).transform(pages[route]!)
    return { path, contents }
  })
  return entries
}

export async function exportParticipantWorkspace(directory: string) {
  const entries = participantEntries()
  const files = entries.map(({ path, contents }) => ({ path, sha256: sha256Hex(contents) }))
  await writeCompletedArtifact(directory, entries, JSON.stringify({ profile: 'farm-participant-v1', files }) + '\n')
}
