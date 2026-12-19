import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import { buildFarmPages } from './build-farm-workspace'
import { farmAsset, farmIcon } from '../resources/functions/drone/agriculture/workspace'

// Keep the same stx page and runtime on USB media and on the loopback server.
type DemoPage = 'demo' | 'mapping' | 'irrigation' | 'harvest' | 'ground' | 'scouting'
export function exportFarmDemo(page: DemoPage = 'demo') {
  return offlinePage(page)
}

// Keep private answer keys outside the public demo options.
export function exportObserverPage() {
  return offlinePage('trial')
}

function offlinePage(page: DemoPage | 'trial') {
  const files = buildFarmPages([page])
  const inline = new HTMLRewriter().on('link[href],script[src]', {
    element(node) {
      const attribute = node.tagName === 'script' ? 'src' : 'href'
      const path = node.getAttribute(attribute)!
      assert(path === farmIcon || farmAsset.test(path))
      const mime = path === farmIcon ? 'image/svg+xml' : path.endsWith('.css') ? 'text/css' : 'text/javascript'
      node.setAttribute(attribute, 'data:' + mime + ';base64,' + Buffer.from(files[path]!).toString('base64'))
    },
  })
  // A single offline page has no sibling workspace routes.
  if (page !== 'demo') inline.on('nav[aria-label="Farm workspace"]', { element(node) { node.remove() } })
  return inline.transform(files['/' + page]!)
}

if (import.meta.main) {
  const target = process.argv[2]
  const options = [['--mapping', 'mapping'], ['--irrigation', 'irrigation'], ['--harvest', 'harvest'], ['--ground', 'ground'], ['--scouting', 'scouting']] as const
  const page = process.argv.length === 3 ? 'demo' : options.find(([flag]) => flag === process.argv[3])?.[1]
  assert(target && target.endsWith('.html') && process.argv.length <= 4 && page,
    'Supply a new .html file and optionally --mapping, --irrigation, --harvest, --ground or --scouting')
  writeFileSync(target, exportFarmDemo(page), { flag: 'wx', mode: 0o600 })
}
