import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { writePrivateFile } from '@stacksjs/storage/private-file'
import { buildFarmPages } from './build-farm-workspace'
import { writeCompletedArtifact } from '../resources/functions/artifacts/completed-directory'
import { farmAsset, farmIcon, participantPages } from '../resources/functions/drone/agriculture/workspace'

// Keep the same stx page and runtime on USB media and on the loopback server.
type DemoPage = 'marking' | 'demo' | 'mapping' | 'irrigation' | 'soil' | 'harvest' | 'moisture' | 'ground' | 'scouting'
export function exportFarmDemo(page: DemoPage = 'demo') {
  return offlinePage(page)
}

// Keep private answer keys outside the public demo options.
export function exportObserverPage() {
  return offlinePage('trial')
}

function offlinePage(page: DemoPage | 'trial') {
  const files = buildFarmPages([page])
  const inline = inlineAssets(files)
  // A single offline page has no sibling workspace routes.
  if (page !== 'demo') inline.on('nav[aria-label="Farm workspace"]', { element(node) { node.remove() } })
  return inline.transform(files['/' + page]!)
}

function inlineAssets(files: Record<string, string>) {
  return new HTMLRewriter().on('link[href],script[src]', {
    element(node) {
      const attribute = node.tagName === 'script' ? 'src' : 'href'
      const path = node.getAttribute(attribute)!
      assert(path === farmIcon || farmAsset.test(path))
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
  const files = entries.map(({ path, contents }) => ({ path, sha256: createHash('sha256').update(contents).digest('hex') }))
  await writeCompletedArtifact(directory, entries, JSON.stringify({ profile: 'farm-participant-v1', files }) + '\n')
}

if (import.meta.main && process.argv.length === 4 && process.argv[3] === '--participant') {
  await exportParticipantWorkspace(process.argv[2]!)
}
else if (import.meta.main) {
  const target = process.argv[2]
  const options = [['--marking', 'marking'], ['--mapping', 'mapping'], ['--irrigation', 'irrigation'], ['--soil', 'soil'], ['--harvest', 'harvest'], ['--moisture', 'moisture'], ['--ground', 'ground'], ['--scouting', 'scouting']] as const
  const page = process.argv.length === 3 ? 'demo' : options.find(([flag]) => flag === process.argv[3])?.[1]
  assert(target && target.endsWith('.html') && process.argv.length <= 4 && page,
    'Supply a new .html file and optionally --marking, --mapping, --irrigation, --soil, --harvest, --moisture, --ground or --scouting')
  await writePrivateFile(target, exportFarmDemo(page), { exclusive: true, syncDir: true })
}
