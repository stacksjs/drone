import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import { buildFarmPages } from './build-farm-workspace'
import { farmAsset, farmIcon } from '../resources/functions/drone/agriculture/workspace'

// Keep the same stx page and runtime on USB media and on the loopback server.
export function exportFarmDemo(page: 'demo' | 'mapping' = 'demo') {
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
  if (page === 'mapping') inline.on('nav[aria-label="Farm workspace"]', { element(node) { node.remove() } })
  return inline.transform(files['/' + page]!)
}

if (import.meta.main) {
  const target = process.argv[2]
  const mapping = process.argv[3] === '--mapping'
  assert(target?.endsWith('.html') && process.argv.length === (mapping ? 4 : 3), 'Supply a new .html file and optionally --mapping')
  writeFileSync(target!, exportFarmDemo(mapping ? 'mapping' : 'demo'), { flag: 'wx', mode: 0o600 })
}
